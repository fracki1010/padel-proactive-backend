'use strict';

// Pure checks for the rounds zone format (zones of four) and the octavos crossings.
// No database: every input is fixed.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  buildRoundsZoneFixtures,
  crossingsFromRoundOne,
  computeZoneStandings,
  playoffCrossingsSixteen,
} = require('../services/tournamentScheduling');

const ids = (count) => Array.from({ length: count }, (_, index) => `t${index + 1}`);

test('rounds fixtures: sixteen pairs make four zones of four with round one A and B', () => {
  const result = buildRoundsZoneFixtures(ids(16), 4);
  assert.equal(result.ok, true);
  assert.deepEqual(result.zones.map((zone) => zone.name), ['A', 'B', 'C', 'D']);
  assert.deepEqual(result.zones[0].teamIds, ['t1', 't2', 't3', 't4']);
  assert.deepEqual(result.zones[0].roundOne, [['t1', 't2'], ['t3', 't4']]);
});

test('rounds fixtures refuse a team count that does not make zones of four', () => {
  const result = buildRoundsZoneFixtures(ids(12), 4);
  assert.equal(result.ok, false);
});

test('crossings: X is winner A against loser B, Y is loser A against winner B', () => {
  const resultA = { teamA: 't1', teamB: 't2', winner: 't1' };
  const resultB = { teamA: 't3', teamB: 't4', winner: 't4' };
  const result = crossingsFromRoundOne(resultA, resultB);
  assert.equal(result.ok, true);
  assert.deepEqual(result.pairs, [['t1', 't3'], ['t2', 't4']]);
});

test('crossings refuse a round-one match without a winner', () => {
  const result = crossingsFromRoundOne({ teamA: 't1', teamB: 't2', winner: null }, { teamA: 't3', teamB: 't4', winner: 't3' });
  assert.equal(result.ok, false);
});

test('rounds zone: when every pair ends with one win and equal sets, all four need a draw', () => {
  // A: t1 beats t2. B: t3 beats t4. X: t4 beats t1. Y: t2 beats t3.
  // Every team wins once and loses once, with the same set difference (0).
  const results = [
    { teamA: 't1', teamB: 't2', winner: 't1', setsA: 2, setsB: 0, gamesA: null, gamesB: null },
    { teamA: 't3', teamB: 't4', winner: 't3', setsA: 2, setsB: 0, gamesA: null, gamesB: null },
    { teamA: 't1', teamB: 't4', winner: 't4', setsA: 0, setsB: 2, gamesA: null, gamesB: null },
    { teamA: 't2', teamB: 't3', winner: 't2', setsA: 2, setsB: 0, gamesA: null, gamesB: null },
  ];
  const standings = computeZoneStandings(ids(4), results);
  assert.equal(standings.length, 4);
  assert.ok(standings.every((row) => row.wins === 1));
  assert.ok(standings.every((row) => row.needsDraw === true));
});

test('octavos: first and second follow the quarterfinal pattern, third and fourth cross among themselves', () => {
  const zone = (letter, base) => ({
    zone: letter,
    placements: [`${letter}1`, `${letter}2`, `${letter}3`, `${letter}4`],
  });
  const result = playoffCrossingsSixteen([zone('A'), zone('B'), zone('C'), zone('D')]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.pairs, [
    ['A1', 'C2'], ['B1', 'D2'], ['C1', 'A2'], ['D1', 'B2'],
    ['A3', 'C4'], ['B3', 'D4'], ['C3', 'A4'], ['D3', 'B4'],
  ]);
});

test('octavos refuse anything other than four zones of four', () => {
  const zone = (letter) => ({ zone: letter, placements: ['x1', 'x2', 'x3'] });
  const result = playoffCrossingsSixteen([zone('A'), zone('B'), zone('C'), zone('D')]);
  assert.equal(result.ok, false);
});
