'use strict';

// End-to-end run of the tournament scheduling flow against a LOCAL backend and a
// LOCAL test database. It creates a large tournament, lets every player save random
// unavailable blocks, runs the zone phase, the playoff and the automatic proposal
// through the real HTTP API, then checks the schedule against rules computed here,
// independently of the service code.
//
// Usage (backend running on the local port, test MongoDB running):
//   MONGO_URI=mongodb://127.0.0.1:27020/padel-e2e JWT_SECRET=... \
//   node scripts/e2e-tournament-scheduling.js [pairs=16] [zones=4] [courts=3] [seed=7]
//
// It refuses to run unless MONGO_URI points at localhost, so it cannot touch
// production data.

const path = require('path');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const MONGO_URI = process.env.MONGO_URI || '';
const JWT_SECRET = process.env.JWT_SECRET;
const API = process.env.API_BASE || 'http://localhost:3000/api';
const CLUB_SLUG = 'club-principal';

const args = process.argv.slice(2).map(Number);
const PAIRS = args[0] || 16;
const ZONES = args[1] || 4;
const COURTS = args[2] || 3;
const SEED = args[3] || 7;

const Company = require('../src/models/company.model');
const Court = require('../src/models/court.model');
const TimeSlot = require('../src/models/timeSlot.model');
const Tournament = require('../src/models/tournament.model');
const TournamentCategory = require('../src/models/tournamentCategory.model');
const TournamentTeam = require('../src/models/tournamentTeam.model');
const TournamentAvailability = require('../src/models/tournamentAvailability.model');
const ClientAccount = require('../src/models/clientAccount.model');
const TournamentZoneMatch = require('../src/models/tournamentZoneMatch.model');
const TournamentMatch = require('../src/models/tournamentMatch.model');

// Deterministic random numbers, so a failing run can be repeated exactly.
const rng = (seed) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
const random = rng(SEED);
const pick = (list) => list[Math.floor(random() * list.length)];

const toMinutes = (time) => {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
};
const toClock = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

const failures = [];
const check = (name, condition, detail = '') => {
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!condition) failures.push(name);
};

async function api(method, route, token, body) {
  const response = await fetch(`${API}${route}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await response.json().catch(() => ({}));
  return { status: response.status, body: json };
}

async function main() {
  if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(MONGO_URI)) {
    throw new Error('MONGO_URI must point at localhost. This script never runs against production.');
  }
  if (!JWT_SECRET) throw new Error('JWT_SECRET is required to sign the test tokens.');

  await mongoose.connect(MONGO_URI);
  await mongoose.connection.db.dropDatabase();
  console.log(`Run: ${PAIRS} pairs, ${ZONES} zones, ${COURTS} courts, seed ${SEED}`);

  // Club, courts and the club day window (16:00 to 24:00 through two slots).
  const company = await Company.create({ name: 'Club E2E', slug: CLUB_SLUG });
  const courts = await Court.insertMany(
    Array.from({ length: COURTS }, (_, i) => ({ companyId: company._id, name: `C${i + 1}`, isActive: true })),
  );
  await TimeSlot.create({ companyId: company._id, startTime: '16:00', endTime: '17:30', label: 'Tarde', isActive: true, order: 1, price: 0 });
  await TimeSlot.create({ companyId: company._id, startTime: '22:30', endTime: '00:00', label: 'Noche', isActive: true, order: 2, price: 0 });

  // Two tournament days, all courts, in progress.
  const days = ['2026-12-05', '2026-12-06'];
  const tournament = await Tournament.create({
    companyId: company._id,
    name: 'Torneo E2E grande',
    startDate: days[0],
    endDate: days[1],
    courts: courts.map((c) => c._id),
    status: 'in_progress',
    zoneCount: ZONES,
    matchDurationMinutes: 90,
  });
  const category = await TournamentCategory.create({ companyId: company._id, tournament: tournament._id, name: '3ra' });

  // Pairs, each with two players and two client accounts (one per player).
  const adminToken = jwt.sign({ id: 'admin-e2e', companyId: String(company._id), role: 'admin' }, JWT_SECRET, { expiresIn: '2h' });
  const teams = [];
  const players = [];
  for (let i = 0; i < PAIRS; i += 1) {
    const phone1 = `54911${String(10000000 + i * 2).padStart(8, '0')}`;
    const phone2 = `54911${String(10000001 + i * 2).padStart(8, '0')}`;
    const team = await TournamentTeam.create({
      companyId: company._id,
      tournament: tournament._id,
      category: category._id,
      name: `Pareja ${String(i + 1).padStart(2, '0')}`,
      player1Name: `J${i + 1}A`,
      player1Phone: phone1,
      player2Name: `J${i + 1}B`,
      player2Phone: phone2,
    });
    teams.push(team);
    for (const [slot, phone] of [[1, phone1], [2, phone2]]) {
      const account = await ClientAccount.create({
        companyId: company._id,
        name: `Jugador ${i + 1}${slot === 1 ? 'A' : 'B'}`,
        email: `e2e-${i + 1}-${slot}@test.local`,
        phone,
        passwordHash: 'x',
      });
      players.push({ team, slot, phone, account, token: jwt.sign({ id: String(account._id), email: account.email, companyId: String(company._id), type: 'client' }, JWT_SECRET, { expiresIn: '2h' }) });
    }
  }
  check('registered the pairs and their accounts', teams.length === PAIRS && players.length === PAIRS * 2);

  // Every player saves random unavailable blocks (0 to 3 per day), through the API.
  const blocksOf = new Map();
  let saved = 0;
  const failedSaves = [];
  for (const player of players) {
    const blocks = [];
    const count = Math.floor(random() * 4);
    for (let b = 0; b < count; b += 1) {
      const date = pick(days);
      // Starts on a half hour inside the club day (16:00 to 22:30), lasts 30 to 120 minutes.
      const start = 16 * 60 + Math.floor(random() * 14) * 30;
      const length = 30 + Math.floor(random() * 4) * 30;
      blocks.push({ date, start: toClock(start), end: toClock(Math.min(start + length, 24 * 60 - 1)) });
    }
    blocksOf.set(`${player.team._id}|${player.slot}`, blocks);
    const response = await api('PUT', `/public/${CLUB_SLUG}/tournaments/${tournament._id}/teams/${player.team._id}/availability`, player.token, { ranges: blocks });
    if (response.status === 200) saved += 1;
    else if (failedSaves.length < 3) failedSaves.push(`${response.status} ${JSON.stringify(response.body)}`);
  }
  if (failedSaves.length) console.log(`      first save errors: ${failedSaves.join(' | ')}`);
  check('every player saved their blocks through the API', saved === players.length, `${saved}/${players.length}`);

  // The admin proposes times for everything still unplayed, then confirms each one.
  const proposeAndConfirm = async (label) => {
    const response = await api('POST', `/tournaments/${tournament._id}/schedule/propose`, adminToken, {});
    check(`${label}: proposal runs`, response.status === 200, `status ${response.status} ${response.body.error || ''}`);
    const summary = response.body.data || { proposed: 0, pending: [] };
    console.log(`      ${label}: proposed ${summary.proposed}, pending ${summary.pending.length}`);
    const toConfirm = [
      ...(await TournamentZoneMatch.find({ tournament: tournament._id, scheduleStatus: 'proposed' }).lean()).map((m) => ['zone', m]),
      ...(await TournamentMatch.find({ tournament: tournament._id, scheduleStatus: 'proposed' }).lean()).map((m) => ['playoff', m]),
    ];
    let confirmed = 0;
    for (const [kind, match] of toConfirm) {
      const result = await api('POST', `/tournaments/${tournament._id}/schedule/${kind}/${match._id}/confirm`, adminToken, {});
      if (result.status === 200) confirmed += 1;
    }
    check(`${label}: every proposed match confirmed`, confirmed === toConfirm.length, `${confirmed} confirmed`);
    return summary;
  };

  // The zone phase: fixtures, then every zone match is played with random results.
  const generated = await api('POST', `/tournaments/${tournament._id}/categories/${category._id}/zones`, adminToken, {});
  check('zones generated', generated.status === 200 || generated.status === 201, `status ${generated.status} ${generated.body.error || ''}`);
  await proposeAndConfirm('zone');

  const zoneMatches = await TournamentZoneMatch.find({ tournament: tournament._id }).lean();
  let played = 0;
  for (const match of zoneMatches) {
    const aWins = random() < 0.5;
    const loser = pick([0, 1]);
    const result = await api('POST', `/tournaments/${tournament._id}/categories/${category._id}/zone-matches/${match._id}/result`, adminToken, {
      setsA: aWins ? 2 : loser,
      setsB: aWins ? loser : 2,
    });
    if (result.status === 200) played += 1;
  }
  check('all zone matches recorded', played === zoneMatches.length, `${played}/${zoneMatches.length}`);

  // Ties that no criterion separates need the manual draw: set it to the current order.
  const zonesState = await api('GET', `/tournaments/${tournament._id}/categories/${category._id}/zones`, adminToken);
  let drawn = 0;
  for (const zone of zonesState.body.data.zones) {
    if (zone.standings.some((row) => row.needsDraw)) {
      const order = zone.standings.map((row) => row.teamId);
      const response = await api('POST', `/tournaments/${tournament._id}/categories/${category._id}/zones/${zone.name}/draw`, adminToken, { order });
      if (response.status === 200) drawn += 1;
    }
  }
  console.log(`      manual draws set: ${drawn}`);

  // Playoff from the zone results, then the automatic proposal.
  const playoff = await api('POST', `/tournaments/${tournament._id}/categories/${category._id}/playoff`, adminToken, {});
  check('playoff generated', playoff.status === 200, `status ${playoff.status} ${playoff.body.error || ''}`);

  await proposeAndConfirm('playoff');

  // ---- Invariants, checked from the database and the free time each player entered. ----
  const all = await Promise.all([
    TournamentZoneMatch.find({ tournament: tournament._id, scheduleStatus: 'confirmed' }).lean(),
    TournamentMatch.find({ tournament: tournament._id, scheduleStatus: 'confirmed' }).lean(),
  ]);
  const matches = [...all[0], ...all[1]];
  check('at least one match confirmed', matches.length > 0, `${matches.length} matches`);

  // Minute-by-minute busy maps per date, built from the raw blocks and the window.
  const busyOf = (teamId, slot) => {
    const map = {};
    for (const day of days) map[day] = new Array(24 * 60).fill(true);
    for (const day of days) {
      for (let m = 16 * 60; m < 24 * 60; m += 1) map[day][m] = false; // the club window is free
    }
    for (const block of blocksOf.get(`${teamId}|${slot}`) || []) {
      for (let m = toMinutes(block.start); m < toMinutes(block.end); m += 1) map[block.date][m] = true;
    }
    return map;
  };
  const busyCache = new Map();
  const freeMap = (teamId, slot) => {
    const key = `${teamId}|${slot}`;
    if (!busyCache.has(key)) busyCache.set(key, busyOf(teamId, slot));
    return busyCache.get(key);
  };

  let outsideFree = 0;
  for (const match of matches) {
    const date = match.date;
    const from = toMinutes(match.startTime);
    const to = toMinutes(match.endTime);
    const teamA = String(match.teamA);
    const teamB = String(match.teamB);
    for (const teamId of [teamA, teamB]) {
      for (const slot of [1, 2]) {
        const map = freeMap(teamId, slot);
        for (let m = from; m < to; m += 1) {
          if (map[date][m]) {
            outsideFree += 1;
            break;
          }
        }
      }
    }
  }
  check('every scheduled match lies inside both players\' free time', outsideFree === 0, `${outsideFree} conflicts`);

  // No court and no pair double-booked.
  const overlaps = (a, b) => a.from < b.to && b.from < a.to;
  let courtClash = 0;
  let pairClash = 0;
  for (let i = 0; i < matches.length; i += 1) {
    for (let j = i + 1; j < matches.length; j += 1) {
      const a = matches[i];
      const b = matches[j];
      if (a.date !== b.date) continue;
      const spanA = { from: toMinutes(a.startTime), to: toMinutes(a.endTime) };
      const spanB = { from: toMinutes(b.startTime), to: toMinutes(b.endTime) };
      if (!overlaps(spanA, spanB)) continue;
      if (String(a.court) === String(b.court)) courtClash += 1;
      const pairsA = [String(a.teamA), String(a.teamB)];
      const pairsB = [String(b.teamA), String(b.teamB)];
      if (pairsA.some((id) => pairsB.includes(id))) pairClash += 1;
    }
  }
  check('no court is double-booked', courtClash === 0, `${courtClash} clashes`);
  check('no pair plays two matches at the same time', pairClash === 0, `${pairClash} clashes`);

  // A pending match must not have a 90-minute slot where both pairs are free and a court is free.
  // If it did, the proposal missed a time it should have found.
  const pendingDocs = [
    ...(await TournamentZoneMatch.find({ tournament: tournament._id, scheduleStatus: 'pending' }).lean()),
    ...(await TournamentMatch.find({ tournament: tournament._id, scheduleStatus: 'pending' }).lean()),
  ];
  const overlapsSpan = (span, day, from, to) => span.date === day && span.from < to && from < span.to;
  const pairSpans = (teamId) =>
    matches
      .filter((m) => String(m.teamA) === teamId || String(m.teamB) === teamId)
      .map((m) => ({ date: m.date, from: toMinutes(m.startTime), to: toMinutes(m.endTime) }));
  const courtSpansOf = (courtId) =>
    matches
      .filter((m) => String(m.court) === courtId)
      .map((m) => ({ date: m.date, from: toMinutes(m.startTime), to: toMinutes(m.endTime) }));
  const pairFreeAt = (teamId, day, from, to) =>
    [1, 2].every((slot) => {
      const map = freeMap(teamId, slot)[day];
      for (let m = from; m < to; m += 1) if (map[m]) return false;
      return true;
    }) && !pairSpans(teamId).some((span) => overlapsSpan(span, day, from, to));
  const missed = [];
  for (const doc of pendingDocs) {
    if (!doc.teamA || !doc.teamB) continue;
    const a = String(doc.teamA);
    const b = String(doc.teamB);
    let fits = false;
    for (const day of days) {
      for (let start = 16 * 60; start + 90 <= 24 * 60 && !fits; start += 30) {
        const end = start + 90;
        if (!pairFreeAt(a, day, start, end) || !pairFreeAt(b, day, start, end)) continue;
        const courtFree = courts.some((c) => !courtSpansOf(String(c._id)).some((span) => overlapsSpan(span, day, start, end)));
        if (courtFree) fits = true;
      }
    }
    if (fits) missed.push(String(doc._id));
  }
  check('no pending match had a free time with a free court', missed.length === 0, `${pendingDocs.length} pending, ${missed.length} missed`);

  // The public schedule shows exactly the confirmed matches, each with a phase.
  const publicView = await api('GET', `/public/${CLUB_SLUG}/tournaments/${tournament._id}`);
  const schedule = publicView.body.data?.schedule || [];
  check('public schedule lists every confirmed match', schedule.length === matches.length, `${schedule.length} shown, ${matches.length} confirmed`);
  check('every public match has a phase', schedule.every((row) => row.phase), '');

  // A player sees their own matches through my-pairs.
  const sample = players.find((p) => matches.some((m) => String(m.teamA) === String(p.team._id) || String(m.teamB) === String(p.team._id))) || players[0];
  const mine = await api('GET', `/public/${CLUB_SLUG}/tournaments/${tournament._id}/my-pairs`, sample.token);
  const myPair = mine.body.data?.pairs?.[0];
  const expected = matches.filter((m) => String(m.teamA) === String(sample.team._id) || String(m.teamB) === String(sample.team._id)).length;
  check('my-pairs shows the pair its confirmed matches', myPair && myPair.matches.filter((m) => m.status === 'confirmed').length === expected, `${myPair?.matches.length || 0} listed`);

  console.log('');
  console.log(failures.length === 0 ? 'ALL CHECKS PASSED' : `FAILED: ${failures.join('; ')}`);
  await mongoose.disconnect();
  process.exitCode = failures.length === 0 ? 0 : 1;
}

main().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
