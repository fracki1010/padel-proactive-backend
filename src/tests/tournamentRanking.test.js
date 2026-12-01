'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { computeCategoryRanking } = require('../services/tournamentRanking');

const teams = [
  { _id: 't1', name: 'Ana / Beto', player1UserId: 'u-ana', player1Name: 'Ana', player2UserId: 'u-beto', player2Name: 'Beto' },
  { _id: 't2', name: 'Carla / Diego', player1UserId: 'u-carla', player1Name: 'Carla', player2UserId: null, player2Name: 'Diego' },
  { _id: 't3', name: 'Eli / Fer', player1UserId: 'u-eli', player1Name: 'Eli', player2UserId: 'u-fer', player2Name: 'Fer' },
];

const played = (teamA, teamB, winner) => ({ teamA, teamB, winner, status: 'played' });

test('a won match gives 3 points to the pair and to each linked player', () => {
  const { pairs, players } = computeCategoryRanking({
    teams,
    matches: [played('t1', 't2', 't1')],
  });
  const ana = players.find((row) => row.userId === 'u-ana');
  assert.equal(pairs.find((row) => row.teamId === 't1').points, 3);
  assert.equal(ana.points, 3);
  assert.equal(ana.won, 1);
  assert.equal(ana.lost, 0);
});

test('a lost match gives 0 points and counts as a loss', () => {
  const { pairs } = computeCategoryRanking({ teams, matches: [played('t1', 't2', 't2')] });
  const row = pairs.find((item) => item.teamId === 't1');
  assert.equal(row.points, 0);
  assert.equal(row.lost, 1);
});

test('unplayed or winnerless matches are ignored', () => {
  const { pairs } = computeCategoryRanking({
    teams,
    matches: [
      { teamA: 't1', teamB: 't2', winner: null, status: 'ready' },
      { teamA: 't1', teamB: 't2', winner: 't1', status: 'pending' },
    ],
  });
  assert.equal(pairs.every((row) => row.played === 0), true);
});

test('pairs are ordered by points, then wins, then name; ties share a rank', () => {
  const { pairs } = computeCategoryRanking({
    teams,
    matches: [played('t1', 't2', 't1'), played('t3', 't2', 't3')],
  });
  assert.deepEqual(pairs.map((row) => row.rank), [1, 1, 3]);
  assert.equal(pairs[2].teamId, 't2');
});

test('head-to-head is recorded for pairs and for linked players', () => {
  const { pairs, players } = computeCategoryRanking({
    teams,
    matches: [played('t1', 't3', 't1'), played('t1', 't3', 't3')],
  });
  const pairOne = pairs.find((row) => row.teamId === 't1');
  assert.deepEqual(pairOne.opponents.t3, { won: 1, lost: 1 });
  const ana = players.find((row) => row.userId === 'u-ana');
  assert.deepEqual(ana.opponents['u-eli'], { won: 1, lost: 1 });
  assert.deepEqual(ana.opponents['u-fer'], { won: 1, lost: 1 });
});

test('an unlinked rival is not recorded as a head-to-head opponent, but the linked one is', () => {
  const { pairs, players } = computeCategoryRanking({
    teams,
    matches: [played('t1', 't2', 't1')],
  });
  const ana = players.find((row) => row.userId === 'u-ana');
  assert.equal(ana.played, 1);
  // t2 has Carla linked and Diego unlinked: only Carla appears as an opponent.
  assert.deepEqual(ana.opponents, { 'u-carla': { won: 1, lost: 0 } });
  assert.equal(pairs.find((row) => row.teamId === 't2').played, 1);
});

test('a player counts for the match even when the rival pair has no linked client at all', () => {
  const noLinks = [
    ...teams.slice(0, 1),
    { _id: 't4', name: 'Sin / Vincular', player1UserId: null, player1Name: 'Sin', player2UserId: null, player2Name: 'Vincular' },
  ];
  const { players } = computeCategoryRanking({
    teams: noLinks,
    matches: [played('t1', 't4', 't1')],
  });
  const ana = players.find((row) => row.userId === 'u-ana');
  assert.equal(ana.played, 1);
  assert.equal(ana.won, 1);
  assert.deepEqual(ana.opponents, {});
});

test('unlinked players are not listed in the individual ranking', () => {
  const { players } = computeCategoryRanking({ teams, matches: [played('t1', 't2', 't1')] });
  assert.equal(players.some((row) => row.name === 'Diego'), false);
});
