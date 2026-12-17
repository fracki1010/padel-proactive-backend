const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildZoneFixtures } = require('../services/tournamentScheduling');

const ids = (n) => Array.from({ length: n }, (_, i) => `t${i + 1}`);

test('default sizes put the extra teams in the last zones: 11 teams in 3 zones are 3-4-4', () => {
  const result = buildZoneFixtures(ids(11), 3);
  assert.equal(result.ok, true);
  assert.deepEqual(result.zones.map((zone) => zone.teamIds.length), [3, 4, 4]);
  assert.equal(result.zones[1].matches.length, 6); // round robin of four
  assert.equal(result.zones[0].matches.length, 3); // round robin of three
});

test('an explicit size list is used as given when it adds up', () => {
  const result = buildZoneFixtures(ids(10), 3, [3, 3, 4]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.zones.map((zone) => zone.teamIds.length), [3, 3, 4]);
});

test('an explicit size list that does not add up is refused', () => {
  const result = buildZoneFixtures(ids(10), 3, [3, 3, 3]);
  assert.equal(result.ok, false);
});

test('a size list with the wrong number of zones is refused', () => {
  const result = buildZoneFixtures(ids(10), 3, [5, 5]);
  assert.equal(result.ok, false);
});

test('a zone smaller than two teams is refused', () => {
  const result = buildZoneFixtures(ids(4), 2, [1, 3]);
  assert.equal(result.ok, false);
});

const { moveTeamBetweenZones, roundRobinPairs } = require('../services/tournamentScheduling');

test('round robin pairs every team with every other team once', () => {
  assert.equal(roundRobinPairs(['a', 'b', 'c', 'd']).length, 6);
});

test('moving a team updates both zones and keeps the original map untouched', () => {
  const zones = new Map([['A', ['1', '2', '3']], ['B', ['4', '5']]]);
  const plan = moveTeamBetweenZones(zones, '3', 'B');
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.zones.get('A'), ['1', '2']);
  assert.deepEqual(plan.zones.get('B'), ['4', '5', '3']);
  assert.deepEqual(zones.get('A'), ['1', '2', '3']);
});

test('moving a team into its own zone or to an unknown zone is refused', () => {
  const zones = new Map([['A', ['1', '2', '3']], ['B', ['4', '5']]]);
  assert.equal(moveTeamBetweenZones(zones, '1', 'A').ok, false);
  assert.equal(moveTeamBetweenZones(zones, '1', 'Z').ok, false);
});

const { serpentineGroups, zoneSizesFor } = require('../services/tournamentScheduling');

test('seeds 1 and 2 land in different zones, and the rows alternate direction', () => {
  const groups = serpentineGroups(['1', '2', '3', '4', '5', '6'], [3, 3]);
  assert.deepEqual(groups, [['1', '4', '5'], ['2', '3', '6']]);
  assert.notEqual(groups[0].includes('1'), groups[0].includes('2'));
});

test('serpentine respects uneven zone sizes', () => {
  const groups = serpentineGroups(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11'], zoneSizesFor(11, 3));
  assert.deepEqual(groups.map((group) => group.length), [3, 4, 4]);
  assert.equal(groups.flat().length, 11);
});
