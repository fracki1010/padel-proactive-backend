const { test } = require('node:test');
const assert = require('node:assert/strict');
const { numberMatches } = require('../services/tournamentScheduling');

test('numberMatches numbers documents consecutively from the given first number', () => {
  const docs = [{ round: 1 }, { round: 1 }, { round: 2 }];
  numberMatches(docs, 5);
  assert.deepEqual(docs.map((doc) => doc.number), [5, 6, 7]);
});

test('numberMatches with byRound orders bracket matches by round, then position', () => {
  const docs = [
    { round: 2, position: 0 },
    { round: 1, position: 1 },
    { round: 1, position: 0 },
  ];
  numberMatches(docs, 1, { byRound: true });
  assert.equal(docs[2].number, 1); // round 1, position 0
  assert.equal(docs[1].number, 2); // round 1, position 1
  assert.equal(docs[0].number, 3); // round 2
});
