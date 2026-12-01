'use strict';

// Regression: applyWinner receives Mongoose documents from the service layer.
// Spreading a document drops its getters (round, position), so the advanced
// match was never found and recordResult crashed with a 500 in production.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const TournamentMatch = require('../models/tournamentMatch.model');
const { applyWinner } = require('../services/bracket.service');

const ids = {
  companyId: new mongoose.Types.ObjectId(),
  tournament: new mongoose.Types.ObjectId(),
  category: new mongoose.Types.ObjectId(),
};

test('applyWinner advances the winner when given Mongoose documents', () => {
  const teamA = new mongoose.Types.ObjectId();
  const teamB = new mongoose.Types.ObjectId();
  const matches = [
    new TournamentMatch({ ...ids, round: 1, position: 0, teamA, teamB, status: 'ready' }),
    new TournamentMatch({ ...ids, round: 2, position: 0, status: 'pending' }),
  ];

  const result = applyWinner({ matches, round: 1, position: 0, winner: teamA });

  assert.deepEqual(result.errors, []);
  const played = result.matches.find((match) => match.round === 1 && match.position === 0);
  assert.equal(played.status, 'played');
  const next = result.matches.find((match) => match.round === 2 && match.position === 0);
  assert.ok(next, 'the next-round match must be present in the result');
  assert.equal(String(next.teamA), String(teamA));
  assert.equal(next.status, 'pending');
});
