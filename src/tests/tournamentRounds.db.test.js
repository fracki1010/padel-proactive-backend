'use strict';

// Database-backed checks for the rounds zone format (zones of four, two rounds plus
// crossings, then octavos). Needs a MongoDB that is NOT the production one:
//   TEST_MONGO_URI=mongodb://127.0.0.1:27020 node --test src/tests/tournamentRounds.db.test.js
// Without TEST_MONGO_URI the whole file is skipped.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const SKIP = process.env.TEST_MONGO_URI ? false : 'set TEST_MONGO_URI to a non-production MongoDB';

const Company = require('../models/company.model');
const Court = require('../models/court.model');
const Tournament = require('../models/tournament.model');
const TournamentCategory = require('../models/tournamentCategory.model');
const TournamentTeam = require('../models/tournamentTeam.model');
const TournamentMatch = require('../models/tournamentMatch.model');
const TournamentZoneMatch = require('../models/tournamentZoneMatch.model');
const schedule = require('../services/tournamentSchedule.service');

const DAY = '2026-12-02';
let companyId;
let court;

const newTournament = async () => {
  await Tournament.updateMany({ companyId, status: 'in_progress' }, { status: 'finished' });
  const tournament = await Tournament.create({
    companyId,
    name: 'Copa rondas',
    startDate: DAY,
    endDate: DAY,
    courts: [court._id],
    status: 'in_progress',
    zoneCount: 4,
    zoneFormat: 'rounds',
    matchDurationMinutes: 90,
  });
  const category = await TournamentCategory.create({ companyId, tournament: tournament._id, name: '3ra' });
  return { tournament, category };
};

const addTeams = async (tournament, category, count) => {
  for (let index = 0; index < count; index += 1) {
    await TournamentTeam.create({
      companyId,
      tournament: tournament._id,
      category: category._id,
      name: `Pareja ${index + 1}`,
      player1Name: `Jugador ${index}a`,
      player1Phone: `5491${String(index).padStart(8, '0')}`,
      player2Name: `Jugador ${index}b`,
      player2Phone: `5492${String(index).padStart(8, '0')}`,
    });
  }
};

// Team A wins every match in these tests, so the outcome per pair is fixed:
// round one: A wins (team A), B wins (team A). Crossing X: winner of A (team A) against
// loser of B. Crossing Y: loser of A (team A) against winner of B. Games are chosen so no
// zone has a tie left to draw: first 1st, then 2nd, 3rd, 4th in every zone.
const playMatches = async (args, matches, gamesB) => {
  for (let index = 0; index < matches.length; index += 1) {
    const result = await schedule.recordZoneResult({
      ...args,
      matchId: matches[index]._id,
      input: { setsA: 2, setsB: 0, gamesA: 6, gamesB: gamesB(index) },
    });
    assert.equal(result.ok, true, result.error);
  }
};

before(async () => {
  if (SKIP) return;
  await mongoose.connect(process.env.TEST_MONGO_URI, { dbName: `padel-rounds-test-${Date.now()}` });
  const company = await Company.create({ name: 'Club rondas', slug: `club-rounds-${Date.now()}` });
  companyId = company._id;
  court = await Court.create({ companyId, name: 'C1', isActive: true });
});

after(async () => {
  if (SKIP) return;
  await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
});

test('rounds format: the playoff stays refused while the crossing round is unplayed', { skip: SKIP }, async () => {
  const { tournament, category } = await newTournament();
  await addTeams(tournament, category, 16);
  const args = { companyId, tournamentId: tournament._id, categoryId: category._id };

  const zones = await schedule.generateZones(args);
  assert.equal(zones.ok, true, zones.error);
  const roundOne = await TournamentZoneMatch.find({ companyId, tournament: tournament._id }).sort({ zone: 1, _id: 1 }).lean();
  assert.equal(roundOne.length, 8, 'only the first two matches of each zone exist before play');
  assert.ok(roundOne.every((match) => match.round === 1));

  await playMatches(args, roundOne, (index) => (index % 2 === 0 ? 2 : 4));

  const refused = await schedule.generatePlayoff(args);
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 409);
});

test('rounds format: sixteen pairs play two rounds, crossings, then an octavos bracket of sixteen', { skip: SKIP }, async () => {
  const { tournament, category } = await newTournament();
  await addTeams(tournament, category, 16);
  const args = { companyId, tournamentId: tournament._id, categoryId: category._id };

  assert.equal((await schedule.generateZones(args)).ok, true);
  const roundOne = await TournamentZoneMatch.find({ companyId, tournament: tournament._id, round: 1 }).sort({ zone: 1, _id: 1 }).lean();
  await playMatches(args, roundOne, (index) => (index % 2 === 0 ? 2 : 4));

  const crossings = await TournamentZoneMatch.find({ companyId, tournament: tournament._id, round: 2 }).sort({ zone: 1, _id: 1 }).lean();
  assert.equal(crossings.length, 8, 'two crossing matches per zone, created once the first round is played');
  await playMatches(args, crossings, (index) => (index % 2 === 0 ? 0 : 2));

  const playoff = await schedule.generatePlayoff(args);
  assert.equal(playoff.ok, true, playoff.error);
  assert.equal(playoff.data.bracketSize, 16);
  assert.equal(playoff.data.crossings.length, 8);

  const bracket = await TournamentMatch.find({ companyId, category: category._id }).lean();
  assert.equal(bracket.length, 15, 'octavos 8 + quarterfinals 4 + semifinals 2 + final 1');
  assert.equal(bracket.filter((match) => match.round === 1).length, 8);
  assert.ok(bracket.filter((match) => match.round === 1).every((match) => match.teamA && match.teamB));
});
