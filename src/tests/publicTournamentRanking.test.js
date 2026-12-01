'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildClubRanking } = require('../services/publicTournament.service');

const teams = [
  { _id: 't1', name: 'Ana / Beto', player1UserId: 'u-ana', player1Name: 'Ana', player2UserId: 'u-beto', player2Name: 'Beto' },
  { _id: 't2', name: 'Carla / Diego', player1UserId: 'u-carla', player1Name: 'Carla', player2UserId: null, player2Name: 'Diego' },
  { _id: 't3', name: 'Eli / Fer', player1UserId: 'u-eli', player1Name: 'Eli', player2UserId: 'u-fer', player2Name: 'Fer' },
];

const played = (tournament, teamA, teamB, winner) => ({
  tournament, teamA, teamB, winner, status: 'played',
});

test('points accumulate across tournaments: more tournaments, more points', () => {
  const rows = buildClubRanking({
    teams,
    matches: [
      played('torneo-1', 't1', 't3', 't1'),
      played('torneo-2', 't1', 't3', 't1'),
      played('torneo-2', 't1', 't2', 't2'),
    ],
  });
  const ana = rows.find((row) => row.userId === 'u-ana');
  assert.equal(ana.won, 2);
  assert.equal(ana.lost, 1);
  assert.equal(ana.points, 6);
  assert.equal(ana.tournaments, 2);
  assert.equal(rows[0].userId, 'u-ana');
});

test('tournaments counts each tournament once per player, not once per match', () => {
  const rows = buildClubRanking({
    teams,
    matches: [played('torneo-1', 't1', 't3', 't1'), played('torneo-1', 't1', 't3', 't3')],
  });
  assert.equal(rows.find((row) => row.userId === 'u-ana').tournaments, 1);
});

test('opponents are resolved to names and unlinked rivals are left out', () => {
  const rows = buildClubRanking({
    teams,
    matches: [played('torneo-1', 't1', 't2', 't1')],
  });
  const ana = rows.find((row) => row.userId === 'u-ana');
  assert.deepEqual(ana.opponents, [{ name: 'Carla', won: 1, lost: 0 }]);
});

test('an empty club returns an empty ranking', () => {
  assert.deepEqual(buildClubRanking({ teams: [], matches: [] }), []);
});
