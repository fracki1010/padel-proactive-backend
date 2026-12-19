const { test } = require('node:test');
const assert = require('node:assert/strict');
const { planFormats, slotsPerDay, bracketPhases } = require('../services/tournamentPlanner');

const base = { courts: 3, dayMinutes: 480, matchMinutes: 90 };
const byId = (plan, id) => plan.options.find((option) => option.id === id);

test('slots per day: courts times the matches each court hosts', () => {
  assert.equal(slotsPerDay(base), 15);
  assert.equal(slotsPerDay({ ...base, courts: 0 }), 0);
});

test('a bracket of sixteen has eight, four, two and one matches per phase', () => {
  assert.deepEqual(bracketPhases(16).map((phase) => phase.matches), [8, 4, 2, 1]);
  assert.equal(bracketPhases(16)[0].name, 'Octavos de final');
});

test('sixteen pairs: the options and their matchdays are computed', () => {
  const plan = planFormats({ teams: 16, days: 5, ...base });
  assert.equal(byId(plan, 'direct').minDays, 4);
  assert.equal(byId(plan, 'direct').maxDays, 15);
  assert.equal(byId(plan, 'round_robin-4').totalMatches, 31);
  assert.equal(byId(plan, 'round_robin-4').minDays, 5);
  assert.equal(byId(plan, 'round_robin-8').totalMatches, 23);
  assert.equal(byId(plan, 'rounds-4').minDays, 6);
});

test('five days exactly: the rounds option does not fit, the others do', () => {
  const plan = planFormats({ teams: 16, days: 5, ...base });
  assert.equal(byId(plan, 'rounds-4').fitsDays, false);
  assert.equal(byId(plan, 'direct').fitsDays, true);
  assert.equal(byId(plan, 'round_robin-4').fitsDays, true);
  assert.equal(byId(plan, 'round_robin-8').fitsDays, true);
});

test('without ranking, the recommendation prefers more zone matches per pair', () => {
  const plan = planFormats({ teams: 16, days: 5, ...base });
  assert.equal(plan.recommended.id, 'round_robin-4');
});

test('four days exactly leaves only the direct bracket', () => {
  const plan = planFormats({ teams: 16, days: 4, ...base });
  assert.equal(plan.recommended.id, 'direct');
  assert.equal(plan.reason, null);
});

test('when no option fits the days, there is no recommendation and a reason', () => {
  const plan = planFormats({ teams: 16, days: 3, ...base });
  assert.equal(plan.recommended, null);
  assert.match(plan.reason, /ninguna opción/i);
});

test('ten pairs only allow zones of four with the default sizes; eight zones are refused', () => {
  const plan = planFormats({ teams: 10, days: 10, ...base });
  assert.deepEqual(plan.options.map((option) => option.id), ['round_robin-4']);
  assert.deepEqual(plan.options[0].zoneSizes, [2, 2, 3, 3]);
});

test('zone spread: sixteen pairs with equal strengths spread evenly across four zones', () => {
  const strengths = Array.from({ length: 16 }, (_, index) => index + 1);
  const plan = planFormats({ teams: 16, days: 5, strengths, ...base });
  assert.equal(byId(plan, 'round_robin-4').zoneSpread, 0);
  assert.equal(byId(plan, 'direct').zoneSpread, null);
});

test('the zone spread decides between otherwise equal options', () => {
  const strengths = Array.from({ length: 16 }, (_, index) => index + 1);
  const plan = planFormats({ teams: 16, days: 5, strengths, ...base });
  assert.equal(plan.recommended.id, 'round_robin-4');
});

test('each option explains what will be built in plain sentences', () => {
  const plan = planFormats({ teams: 16, days: 5, ...base });
  const option = byId(plan, 'round_robin-8');
  assert.ok(option.explanation.some((line) => line.startsWith('8 zonas (2-2-2-2-2-2-2-2 parejas)')));
  assert.ok(option.explanation.some((line) => line.includes('juega contra el 2° de la zona opuesta')));
  assert.ok(option.explanation.some((line) => line.includes('Total: 23 partidos')));
});

test('the four-zone explanation names the real quarterfinal crossings', () => {
  const plan = planFormats({ teams: 16, days: 5, ...base });
  const option = byId(plan, 'round_robin-4');
  assert.ok(option.explanation.some((line) => line.includes('A1 contra C2, B1 contra D2, C1 contra A2 y D1 contra B2')));
  assert.ok(!option.explanation.some((line) => line.includes('el 1° de una contra el 2° de la otra')));
});
