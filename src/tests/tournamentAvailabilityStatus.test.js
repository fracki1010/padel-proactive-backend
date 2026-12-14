'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { availabilityStatus } = require('../services/tournament.service');

test('a pair with no saved player is none', () => {
  assert.equal(availabilityStatus([]), 'none');
});

test('a pair with one saved player is partial, whichever player it is', () => {
  assert.equal(availabilityStatus([1]), 'partial');
  assert.equal(availabilityStatus([2]), 'partial');
});

test('a pair with both players saved is complete', () => {
  assert.equal(availabilityStatus([1, 2]), 'complete');
  assert.equal(availabilityStatus([2, 1]), 'complete');
});
