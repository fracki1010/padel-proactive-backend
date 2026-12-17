const { test } = require('node:test');
const assert = require('node:assert/strict');
const circuit = require('../services/tournamentCircuit');

const team = (id, p1, p2) => ({
  _id: id, name: `${p1}/${p2}`,
  player1Name: p1, player1Phone: '111', player2Name: p2, player2Phone: '222',
});

test('a pair key does not depend on the order of its players', () => {
  const a = team('t1', 'Ana', 'Bea');
  const b = { ...team('t2', 'Bea', 'Ana'), player1Phone: '222', player2Phone: '111' };
  assert.equal(circuit.pairKey(a), circuit.pairKey(b));
});

test('zone wins and the bracket stage add up per team with the default scale', () => {
  const teams = [team('A', 'a1', 'a2'), team('B', 'b1', 'b2'), team('C', 'c1', 'c2'), team('D', 'd1', 'd2')];
  const zoneMatches = [{ status: 'played', winner: 'A' }, { status: 'played', winner: 'A' }];
  const bracketMatches = [
    { round: 1, status: 'played', winner: 'A', teamA: 'A', teamB: 'B' },
    { round: 1, status: 'played', winner: 'C', teamA: 'C', teamB: 'D' },
    { round: 2, status: 'played', winner: 'A', teamA: 'A', teamB: 'C' },
  ];
  const points = circuit.categoryPoints({ teams, zoneMatches, bracketMatches, bracketSize: 4 });
  // In a bracket of four, round one is the semifinal: its losers get semifinal points.
  // A: two zone wins (6) + champion (100); C: finalist (60); B and D: semifinal (40 each).
  assert.equal(points.get('A'), 6 + 100);
  assert.equal(points.get('C'), 60);
  assert.equal(points.get('B'), 40);
  assert.equal(points.get('D'), 40);
});

test('a custom scale replaces only the keys it sets', () => {
  const scale = circuit.withScale({ champion: 50 });
  assert.equal(scale.champion, 50);
  assert.equal(scale.finalist, circuit.DEFAULT_POINTS_SCALE.finalist);
});

test('aggregate sums a pair over tournaments and ranks ties together', () => {
  const rows = circuit.aggregateRanking([
    { key: 'x', name: 'X', points: 10 },
    { key: 'x', name: 'X', points: 5 },
    { key: 'y', name: 'Y', points: 15 },
    { key: 'z', name: 'Z', points: 1 },
  ]);
  assert.deepEqual(rows.map((r) => [r.key, r.points, r.rank]), [['x', 15, 1], ['y', 15, 1], ['z', 1, 3]]);
});

test('proposed seeds put the strongest pairs first and pairs without points keep name order', () => {
  const teams = [team('t1', 'Ana', 'Bea'), team('t2', 'Cris', 'Dani'), team('t3', 'Eli', 'Fer')];
  const ranking = new Map([[circuit.pairKey(teams[1]), { points: 90 }]]);
  const proposal = circuit.proposeSeeds(teams, ranking);
  assert.equal(proposal[0].teamId, 't2');
  assert.deepEqual(proposal.map((row) => row.proposedSeed), [1, 2, 3]);
});
