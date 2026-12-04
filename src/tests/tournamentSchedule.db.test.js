'use strict';

// Database-backed checks for the zone phase and the schedule. They need a MongoDB
// that is NOT the production one. Run them with:
//   TEST_MONGO_URI=mongodb://127.0.0.1:27020 node --test src/tests/tournamentSchedule.db.test.js
// Without TEST_MONGO_URI the whole file is skipped, so the pre-commit hook never
// depends on a database.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const SKIP = process.env.TEST_MONGO_URI ? false : 'set TEST_MONGO_URI to a non-production MongoDB';

const Company = require('../models/company.model');
const Court = require('../models/court.model');
const TimeSlot = require('../models/timeSlot.model');
const Tournament = require('../models/tournament.model');
const TournamentCategory = require('../models/tournamentCategory.model');
const TournamentTeam = require('../models/tournamentTeam.model');
const TournamentMatch = require('../models/tournamentMatch.model');
const TournamentZoneMatch = require('../models/tournamentZoneMatch.model');
const TournamentAvailability = require('../models/tournamentAvailability.model');
const ClientAccount = require('../models/clientAccount.model');
const schedule = require('../services/tournamentSchedule.service');
const publicTournament = require('../services/publicTournament.service');

const DAY = '2026-12-02';

let companyId;
let court;
let slot;

const newTournament = async (overrides = {}) => {
  // An in-progress tournament blocks its courts for its dates, so earlier test
  // tournaments on the same court must be closed before the next one starts.
  await Tournament.updateMany({ companyId, status: 'in_progress' }, { status: 'finished' });
  const tournament = await Tournament.create({
    companyId,
    name: 'Copa prueba',
    startDate: DAY,
    endDate: DAY,
    courts: [court._id],
    status: 'in_progress',
    zoneCount: 1,
    matchDurationMinutes: 90,
    ...overrides,
  });
  const category = await TournamentCategory.create({ companyId, tournament: tournament._id, name: '3ra' });
  return { tournament, category };
};

const newTeam = (tournament, category, name, phone) =>
  TournamentTeam.create({
    companyId,
    tournament: tournament._id,
    category: category._id,
    name,
    player1Name: name,
    player1Phone: phone,
    player2Name: `${name} B`,
    player2Phone: `${phone}9`,
  });

// Both players of each pair save their availability with no blocks: free all day.
const freeAllDay = (tournament, teams) =>
  Promise.all(
    teams.flatMap((team) =>
      [1, 2].map((player) =>
        mongoose.connection.collection('tournamentavailabilities').insertOne({
          companyId,
          tournament: tournament._id,
          team: team._id,
          player,
          ranges: [],
        }),
      ),
    ),
  );

// Saves the blocks one player does not work, as the player's own account would.
const blockPlayer = (tournament, team, player, ranges) =>
  mongoose.connection.collection('tournamentavailabilities').insertOne({
    companyId,
    tournament: tournament._id,
    team: team._id,
    player,
    ranges,
  });

const phones = { t1: '5491100000001', t2: '5491100000002', t3: '5491100000003' };

before(async () => {
  if (SKIP) return;
  await mongoose.connect(process.env.TEST_MONGO_URI, { dbName: `padel-schedule-test-${Date.now()}` });
  const company = await Company.create({ name: 'Club prueba', slug: `club-${Date.now()}` });
  companyId = company._id;
  court = await Court.create({ companyId, name: 'C1', isActive: true });
  slot = await TimeSlot.create({ companyId, startTime: '16:00', endTime: '17:30', label: '16:00', isActive: true, order: 1, price: 0 });
  // The club day is 16:00 to 19:00 (two consecutive 90-minute matches).
  await TimeSlot.create({ companyId, startTime: '17:30', endTime: '19:00', label: '17:30', isActive: true, order: 2, price: 0 });
});

after(async () => {
  if (SKIP) return;
  await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
});

test('a manual draw resolves a zone tie only when it covers the tied group', { skip: SKIP }, async () => {
  const { tournament, category } = await newTournament();
  const [a, b, c] = await Promise.all([
    newTeam(tournament, category, 'Ana', phones.t1),
    newTeam(tournament, category, 'Beto', phones.t2),
    newTeam(tournament, category, 'Caro', phones.t3),
  ]);
  await schedule.generateZones({ companyId, tournamentId: tournament._id, categoryId: category._id });

  // Every team wins once: a three-way tie on wins, sets and (no games) everything.
  // Fixture order is (a,b), (a,c), (b,c); the winners are a, c and b.
  const winners = new Map([
    [`${a._id}|${b._id}`, a._id],
    [`${a._id}|${c._id}`, c._id],
    [`${b._id}|${c._id}`, b._id],
  ]);
  const matches = await TournamentZoneMatch.find({ tournament: tournament._id }).sort({ _id: 1 }).lean();
  for (const match of matches) {
    const winner = winners.get(`${match.teamA}|${match.teamB}`);
    assert.ok(winner, 'every zone match is one of the three fixtures');
    const aWins = String(winner) === String(match.teamA);
    const result = await schedule.recordZoneResult({
      companyId, tournamentId: tournament._id, categoryId: category._id,
      matchId: match._id, input: { setsA: aWins ? 2 : 0, setsB: aWins ? 0 : 2 },
    });
    assert.equal(result.ok, true, result.error);
  }

  const beforeDraw = await schedule.getZones({ companyId, tournamentId: tournament._id, categoryId: category._id });
  assert.ok(beforeDraw.data.zones[0].standings.every((row) => row.needsDraw === true));

  const refused = await schedule.setZoneDraw({
    companyId, tournamentId: tournament._id, categoryId: category._id, zone: 'A', order: [String(a._id)],
  });
  assert.equal(refused.ok, false);

  const drawn = await schedule.setZoneDraw({
    companyId, tournamentId: tournament._id, categoryId: category._id, zone: 'A',
    order: [String(c._id), String(a._id), String(b._id)],
  });
  assert.equal(drawn.ok, true, drawn.error);

  const afterDraw = await schedule.getZones({ companyId, tournamentId: tournament._id, categoryId: category._id });
  assert.ok(afterDraw.data.zones[0].standings.every((row) => row.needsDraw === false));
  assert.equal(afterDraw.data.zones[0].standings[0].teamId, String(c._id));
});

test('a client cannot edit availability for a pair that is not theirs', { skip: SKIP }, async () => {
  const { tournament, category } = await newTournament();
  const [team] = await Promise.all([newTeam(tournament, category, 'Dani', phones.t1)]);
  const stranger = await ClientAccount.create({
    companyId, name: 'Otro', email: `otro-${Date.now()}@test.local`, phone: phones.t2, passwordHash: 'x',
  });
  const refused = await schedule.saveMyAvailability({
    companyId, tournamentId: tournament._id, clientAccountId: stranger._id, teamId: team._id,
    input: { ranges: [{ date: DAY, start: '16:00', end: '18:00' }] },
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 403);
});

test('a confirmed time that a booking takes after the proposal turns pending', { skip: SKIP }, async () => {
  const { tournament, category } = await newTournament();
  const teams = await Promise.all([
    newTeam(tournament, category, 'Uno', phones.t1),
    newTeam(tournament, category, 'Dos', phones.t2),
    newTeam(tournament, category, 'Tres', phones.t3),
  ]);
  await freeAllDay(tournament, teams);
  await schedule.generateZones({ companyId, tournamentId: tournament._id, categoryId: category._id });

  const proposal = await schedule.proposeForTournament({ companyId, tournamentId: tournament._id });
  assert.equal(proposal.ok, true, proposal.error);
  assert.equal(proposal.data.proposed, 2);
  assert.equal(proposal.data.pending.length, 1);

  const proposed = await TournamentZoneMatch.findOne({ tournament: tournament._id, scheduleStatus: 'proposed', startTime: '16:00' });
  assert.ok(proposed, 'the first match is proposed at 16:00');

  // A client books the same court and time after the proposal was made.
  await mongoose.connection.collection('bookings').insertOne({
    companyId, court: court._id, date: new Date(`${DAY}T00:00:00Z`), timeSlot: slot._id,
    status: 'confirmado', clientName: 'Externo', clientPhone: '5491100000999',
  });

  const confirmed = await schedule.confirmMatch({
    companyId, tournamentId: tournament._id, kind: 'zone', matchId: proposed._id,
  });
  assert.equal(confirmed.ok, false);
  assert.equal(confirmed.status, 409);
  const reloaded = await TournamentZoneMatch.findById(proposed._id).lean();
  assert.equal(reloaded.scheduleStatus, 'pending');
});

test('only confirmed matches reach the public schedule, labelled by phase', { skip: SKIP }, async () => {
  const { tournament, category } = await newTournament({ name: 'Copa publica' });
  const teams = await Promise.all([
    newTeam(tournament, category, 'Pub1', '5491100000011'),
    newTeam(tournament, category, 'Pub2', '5491100000012'),
    newTeam(tournament, category, 'Pub3', '5491100000013'),
  ]);
  await freeAllDay(tournament, teams);
  await schedule.generateZones({ companyId, tournamentId: tournament._id, categoryId: category._id });
  await schedule.proposeForTournament({ companyId, tournamentId: tournament._id });

  const before = await publicTournament.getPublicTournament({ companyId, id: tournament._id });
  assert.equal(before.data.schedule.length, 0, 'proposals are not public');

  const toConfirm = await TournamentZoneMatch.findOne({ tournament: tournament._id, scheduleStatus: 'proposed' });
  const confirmed = await schedule.confirmMatch({ companyId, tournamentId: tournament._id, kind: 'zone', matchId: toConfirm._id });
  assert.equal(confirmed.ok, true, confirmed.error);

  const after = await publicTournament.getPublicTournament({ companyId, id: tournament._id });
  assert.equal(after.data.schedule.length, 1);
  assert.match(after.data.schedule[0].phase, /^Zona /);
  assert.equal(after.data.schedule[0].startTime, toConfirm.startTime);
});

test('a player block removes that time from the pair', { skip: SKIP }, async () => {
  const { tournament, category } = await newTournament({ name: 'Copa bloqueos' });
  const teams = await Promise.all([
    newTeam(tournament, category, 'Bloq1', '5491100000021'),
    newTeam(tournament, category, 'Bloq2', '5491100000022'),
  ]);
  const [mine, other] = teams;
  await freeAllDay(tournament, teams);
  // Player 1 of "mine" does not work the whole club day, so the pair has no time at all.
  await TournamentAvailability.deleteOne({ companyId, tournament: tournament._id, team: mine._id, player: 1 });
  await blockPlayer(tournament, mine, 1, [{ date: DAY, start: '16:00', end: '19:00' }]);
  await schedule.generateZones({ companyId, tournamentId: tournament._id, categoryId: category._id });

  const proposal = await schedule.proposeForTournament({ companyId, tournamentId: tournament._id });
  assert.equal(proposal.ok, true, proposal.error);
  assert.equal(proposal.data.proposed, 0);
  assert.equal(proposal.data.pending.length, 1);
  assert.equal(proposal.data.pending[0].reason, 'no_common_time');
  assert.ok(other);
});

test('a pair with a player who saved nothing is proposed and flagged as unverified', { skip: SKIP }, async () => {
  const { tournament, category } = await newTournament({ name: 'Copa sin carga' });
  const [a, b] = await Promise.all([
    newTeam(tournament, category, 'Sin1', '5491100000031'),
    newTeam(tournament, category, 'Sin2', '5491100000032'),
  ]);
  await mongoose.connection.collection('tournamentavailabilities').insertOne({
    companyId, tournament: tournament._id, team: a._id, player: 1, ranges: [],
  });
  await schedule.generateZones({ companyId, tournamentId: tournament._id, categoryId: category._id });

  const proposal = await schedule.proposeForTournament({ companyId, tournamentId: tournament._id });
  assert.equal(proposal.ok, true, proposal.error);
  assert.ok(proposal.data.proposed > 0);
  assert.ok(proposal.data.unverified > 0);
  assert.ok(b);
});

test('a client saves blocks only for the player slot that matches their phone', { skip: SKIP }, async () => {
  const { tournament, category } = await newTournament({ name: 'Copa slot' });
  const team = await newTeam(tournament, category, 'Slot1', '5491100000041');
  const client = await ClientAccount.create({
    companyId, name: 'Jugador dos', email: `slot-${Date.now()}@test.local`, phone: '5491100000041' + '9', passwordHash: 'x',
  });
  const saved = await schedule.saveMyAvailability({
    companyId, tournamentId: tournament._id, clientAccountId: client._id, teamId: team._id,
    input: { ranges: [{ date: DAY, start: '18:00', end: '19:00' }] },
  });
  assert.equal(saved.ok, true, saved.error);
  assert.equal(saved.data.player, 2);
  const record = await mongoose.connection.collection('tournamentavailabilities').findOne({ team: team._id, player: 2 });
  assert.ok(record, 'the block is stored under player 2');
});

