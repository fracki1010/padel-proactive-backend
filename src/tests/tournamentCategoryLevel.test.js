'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { categoryLevel, blockingLevel } = require('../services/tournamentCategoryLevel');
const { validateCategoryInput } = require('../services/tournament.service');

test('a category name without its level number is rejected on create and update', () => {
  assert.equal(validateCategoryInput({ name: 'Tercera firme' }).errors.length, 1);
  assert.equal(validateCategoryInput({ name: 'Tercera firme' }, { partial: true }).errors.length, 1);
  assert.equal(validateCategoryInput({ name: '3ra Firme' }).errors.length, 0);
  assert.equal(validateCategoryInput({ name: '3ra Firme' }).data.name, '3ra Firme');
});

test('the level is the number that starts the category name', () => {
  assert.equal(categoryLevel('1ra'), 1);
  assert.equal(categoryLevel(' 3ra Categoría'), 3);
  assert.equal(categoryLevel('Mixta'), null);
  assert.equal(categoryLevel(undefined), null);
});

test('playing a higher level (smaller number) blocks a lower one', () => {
  // Played 2da (2), wants to enter 3ra (3): blocked.
  assert.equal(blockingLevel(3, [2]), 2);
});

test('the same or a higher target level is not blocked', () => {
  assert.equal(blockingLevel(2, [2]), null);
  assert.equal(blockingLevel(1, [2]), null);
});

test('the highest played level is the one reported', () => {
  assert.equal(blockingLevel(4, [3, 2]), 2);
});

test('a category without a level never blocks, and nothing played never blocks', () => {
  assert.equal(blockingLevel(null, [1]), null);
  assert.equal(blockingLevel(3, []), null);
  assert.equal(blockingLevel(3, [null]), null);
});
