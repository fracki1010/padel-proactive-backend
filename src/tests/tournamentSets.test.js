'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { resolveSets } = require('../services/tournamentSets');

test('two straight sets derive set and game totals', () => {
  const result = resolveSets([{ a: 6, b: 1 }, { a: 6, b: 4 }]);
  assert.equal(result.ok, true);
  assert.deepEqual([result.setsA, result.setsB, result.gamesA, result.gamesB, result.winner], [2, 0, 12, 5, 'A']);
});

test('a super tiebreak third set decides the match and adds no games', () => {
  const result = resolveSets([{ a: 6, b: 1 }, { a: 3, b: 6 }, { a: 6, b: 10 }]);
  assert.equal(result.ok, true);
  assert.deepEqual([result.setsA, result.setsB, result.gamesA, result.gamesB, result.winner], [1, 2, 9, 7, 'B']);
  assert.equal(result.sets[2].superTiebreak, true);
});

test('a regular third set counts its games', () => {
  const result = resolveSets([{ a: 6, b: 4 }, { a: 4, b: 6 }, { a: 7, b: 5 }]);
  assert.equal(result.ok, true);
  assert.deepEqual([result.gamesA, result.gamesB], [17, 15]);
});

test('a match must end at two sets, and extra sets are rejected', () => {
  assert.equal(resolveSets([{ a: 6, b: 1 }, { a: 6, b: 2 }, { a: 6, b: 3 }]).ok, false);
  assert.equal(resolveSets([{ a: 6, b: 1 }, { a: 4, b: 6 }]).ok, false);
});

test('impossible set scores are rejected', () => {
  assert.equal(resolveSets([{ a: 6, b: 5 }, { a: 6, b: 1 }]).ok, false);
  assert.equal(resolveSets([{ a: 6, b: 6 }, { a: 6, b: 1 }]).ok, false);
  assert.equal(resolveSets([{ a: 6, b: 1 }, { a: 6, b: 1 }, { a: 10, b: 9 }]).ok, false);
});

test('a super tiebreak is only valid as the third set', () => {
  assert.equal(resolveSets([{ a: 6, b: 1 }, { a: 6, b: 10 }]).ok, false);
});
