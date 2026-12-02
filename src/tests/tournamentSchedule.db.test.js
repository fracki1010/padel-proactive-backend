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

// Each pair is free 16:00 to 19:00 on the tournament day.
const freeAllDay = (tournament, teams) =>
  Promise.all(
    teams.map((team) =>
      mongoose.connection.collection('tournamentavailabilities').insertOne({
        companyId,
        tournament: tournament._id,
        team: team._id,
        ranges: [{ date: DAY, start: '16:00', end: '19:00' }],
      }),
    ),
  );

const phones = { t1: '5491100000001', t2: '5491100000002', t3: '5491100000003' };

before(async () => {
  if (SKIP) return;
  await mongoose.connect(process.env.TEST_MONGO_URI, { dbName: `padel-schedule-test-${Date.now()}` });
  const company = await Company.create({ name: 'Club prueba', slug: `club-${Date.now()}` });
  companyId = company._id;
  court = await Court.create({ companyId, name: 'C1', isActive: true });
  slot = await TimeSlot.create({ companyId, startTime: '16:00', endTime: '17:30', label: '16:00', isActive: true, order: 1, price: 0 });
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
