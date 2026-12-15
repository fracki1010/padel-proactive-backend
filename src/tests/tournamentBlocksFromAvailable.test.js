'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { blocksFromAvailable } = require('../services/tournamentScheduling');

const DAY = '2026-12-03';

test('a playable window leaves the rest of the day blocked, before and after', () => {
  assert.deepEqual(blocksFromAvailable([DAY], { [DAY]: [{ start: '18:00', end: '22:00' }] }), [
    { date: DAY, start: '00:00', end: '18:00' },
    { date: DAY, start: '22:00', end: '24:00' },
  ]);
});

test('a date with no playable window is blocked all day', () => {
  assert.deepEqual(blocksFromAvailable([DAY], {}), [{ date: DAY, start: '00:00', end: '24:00' }]);
});

test('a full-day window produces no blocks', () => {
  assert.deepEqual(blocksFromAvailable([DAY], { [DAY]: [{ start: '00:00', end: '24:00' }] }), []);
});

test('overlapping and unsorted windows are handled as one union', () => {
  const blocks = blocksFromAvailable([DAY], {
    [DAY]: [{ start: '20:00', end: '23:00' }, { start: '18:00', end: '21:00' }],
  });
  assert.deepEqual(blocks, [
    { date: DAY, start: '00:00', end: '18:00' },
    { date: DAY, start: '23:00', end: '24:00' },
  ]);
});

test('each date is converted independently', () => {
  const blocks = blocksFromAvailable(['2026-12-03', '2026-12-04'], {
    '2026-12-04': [{ start: '08:00', end: '10:00' }],
  });
  assert.deepEqual(blocks, [
    { date: '2026-12-03', start: '00:00', end: '24:00' },
    { date: '2026-12-04', start: '00:00', end: '08:00' },
    { date: '2026-12-04', start: '10:00', end: '24:00' },
  ]);
});

test('a block that runs to the end of the day validates, but a range cannot start at 24:00', () => {
  const bounds = { startDate: DAY, endDate: DAY };
  const ok = require('../services/tournamentScheduling').validateAvailabilityRanges(
    [{ date: DAY, start: '22:00', end: '24:00' }], bounds,
  );
  assert.equal(ok.ok, true);
  const bad = require('../services/tournamentScheduling').validateAvailabilityRanges(
    [{ date: DAY, start: '24:00', end: '24:00' }], bounds,
  );
  assert.equal(bad.ok, false);
});
