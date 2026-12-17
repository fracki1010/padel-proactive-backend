const { test } = require('node:test');
const assert = require('node:assert/strict');
const { playoffCrossingsEight } = require('../services/tournamentScheduling');

const ZONES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
const zones = () => ZONES.map((zone) => ({ zone, first: `${zone}1`, second: `${zone}2` }));

test('eight zones of two produce eight pairs that use each qualifier exactly once', () => {
  const result = playoffCrossingsEight(zones());
  assert.equal(result.ok, true);
  assert.equal(result.pairs.length, 8);
  const used = result.pairs.flat().sort();
  assert.deepEqual(used, ZONES.flatMap((zone) => [`${zone}1`, `${zone}2`]).sort());
});

test('a first place never meets a second place from its own zone', () => {
  const result = playoffCrossingsEight(zones());
  for (const [teamA, teamB] of result.pairs) {
    assert.notEqual(teamA[0], teamB[0]);
  }
});

test('eight zones with a missing zone are refused', () => {
  const result = playoffCrossingsEight(zones().slice(0, 7));
  assert.equal(result.ok, false);
});
