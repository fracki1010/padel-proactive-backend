'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  buildZoneFixtures,
  computeZoneStandings,
  playoffCrossings,
  mergeRanges,
  intersectRanges,
  proposeSchedule,
  validateAvailabilityRanges,
  pairOwnsPhone,
} = require('../services/tournamentScheduling');

const TEAMS_12 = Array.from({ length: 12 }, (_, index) => `t${index + 1}`);

// T1 — zone fixtures
test('12 teams in 4 zones make 4 zones of 3 where each pair plays the other two', () => {
  const result = buildZoneFixtures(TEAMS_12, 4);
  assert.equal(result.ok, true);
  assert.equal(result.zones.length, 4);
  for (const zone of result.zones) {
    assert.equal(zone.teamIds.length, 3);
    assert.equal(zone.matches.length, 3);
    for (const teamId of zone.teamIds) {
      const plays = zone.matches.filter(([a, b]) => a === teamId || b === teamId).length;
      assert.equal(plays, 2);
    }
  }
});

test('zone names follow the reference order A, B, C, D', () => {
  const result = buildZoneFixtures(TEAMS_12, 4);
  assert.deepEqual(result.zones.map((zone) => zone.name), ['A', 'B', 'C', 'D']);
});

test('teams that do not split evenly get the extra teams in the last zones', () => {
  const result = buildZoneFixtures(TEAMS_12.slice(0, 10), 4);
  assert.equal(result.ok, true);
  assert.deepEqual(result.zones.map((zone) => zone.teamIds.length), [2, 2, 3, 3]);
});

// T2 — standings
const result = (teamA, teamB, winner, setsA, setsB, extra = {}) => ({
  teamA,
  teamB,
  winner,
  setsA,
  setsB,
  ...extra,
});

test('standings order by wins first', () => {
  const rows = computeZoneStandings(['x', 'y', 'z'], [
    result('x', 'y', 'x', 2, 0),
    result('x', 'z', 'x', 2, 1),
    result('y', 'z', 'y', 2, 1),
  ]);
  assert.deepEqual(rows.map((row) => row.teamId), ['x', 'y', 'z']);
  assert.equal(rows[0].wins, 2);
});

test('a tie on wins is broken by set difference', () => {
  // Each team wins one match. Set differences: y +1, x 0, z -1.
  const rows = computeZoneStandings(['x', 'y', 'z'], [
    result('x', 'y', 'x', 2, 1),
    result('y', 'z', 'y', 2, 0),
    result('z', 'x', 'z', 2, 1),
  ]);
  assert.deepEqual(rows.map((row) => row.teamId), ['y', 'x', 'z']);
  assert.deepEqual(rows.map((row) => row.setDiff), [1, 0, -1]);
});

test('a tie that no criterion resolves is flagged for a manual draw', () => {
  const rows = computeZoneStandings(['x', 'y', 'z'], [
    result('x', 'y', 'x', 2, 0),
    result('y', 'z', 'y', 2, 0),
    result('z', 'x', 'z', 2, 0),
  ]);
  assert.ok(rows.every((row) => row.wins === 1));
  assert.ok(rows.every((row) => row.needsDraw === true));
});

test('game difference breaks a set tie when game scores are provided', () => {
  // Sets are 0 for everyone. Game differences: x +5 (+8 -3), z +1 (-2 +3), y -6 (-8 +2).
  const rows = computeZoneStandings(['x', 'y', 'z'], [
    result('x', 'y', 'x', 2, 0, { gamesA: 12, gamesB: 4 }),
    result('y', 'z', 'y', 2, 0, { gamesA: 12, gamesB: 10 }),
    result('z', 'x', 'z', 2, 0, { gamesA: 12, gamesB: 9 }),
  ]);
  assert.deepEqual(rows.map((row) => row.teamId), ['x', 'z', 'y']);
  assert.deepEqual(rows.map((row) => row.gameDiff), [5, 1, -6]);
  assert.equal(rows.some((row) => row.needsDraw), false);
});

// T3 — playoff crossings
test('four zone winners and runners-up cross as in the reference', () => {
  const standings = ['A', 'B', 'C', 'D'].map((zone) => ({
    zone,
    first: `${zone}1`,
    second: `${zone}2`,
  }));
  const pairs = playoffCrossings(standings);
  assert.equal(pairs.ok, true);
  assert.deepEqual(pairs.pairs, [
    ['A1', 'C2'],
    ['B1', 'D2'],
    ['C1', 'A2'],
    ['D1', 'B2'],
  ]);
});

test('a playoff with other than 8 qualifiers is refused, not padded with byes', () => {
  const standings = ['A', 'B', 'C'].map((zone) => ({ zone, first: `${zone}1`, second: `${zone}2` }));
  const pairs = playoffCrossings(standings);
  assert.equal(pairs.ok, false);
  assert.match(pairs.error, /8/);
});

// T4 — availability merge
test('overlapping and adjacent ranges on the same day are merged', () => {
  const merged = mergeRanges([
    { date: '2026-12-02', start: '16:00', end: '18:00' },
    { date: '2026-12-02', start: '17:30', end: '20:00' },
    { date: '2026-12-02', start: '20:00', end: '21:00' },
    { date: '2026-12-03', start: '09:00', end: '10:00' },
  ]);
  assert.deepEqual(merged, [
    { date: '2026-12-02', start: '16:00', end: '21:00' },
    { date: '2026-12-03', start: '09:00', end: '10:00' },
  ]);
});

// T5 — intersection
test('two pairs share a window only where both are free', () => {
  const shared = intersectRanges(
    [{ date: '2026-12-02', start: '16:00', end: '20:00' }],
    [{ date: '2026-12-02', start: '18:00', end: '22:00' }],
  );
  assert.deepEqual(shared, [{ date: '2026-12-02', start: '18:00', end: '20:00' }]);
});

test('no shared window yields an empty list', () => {
  const shared = intersectRanges(
    [{ date: '2026-12-02', start: '16:00', end: '17:00' }],
    [{ date: '2026-12-02', start: '18:00', end: '19:00' }],
  );
  assert.deepEqual(shared, []);
});

// T6 — proposal
const COURTS = [
  { id: 'C1', busy: [] },
  { id: 'C2', busy: [] },
];

test('a match is proposed at the first common time on the first free court', () => {
  const [proposal] = proposeSchedule({
    matches: [{ id: 'm1', teamA: 'p', teamB: 'q' }],
    availability: {
      p: [{ date: '2026-12-02', start: '16:00', end: '20:00' }],
      q: [{ date: '2026-12-02', start: '16:00', end: '20:00' }],
    },
    courts: COURTS,
    durationMinutes: 90,
    stepMinutes: 30,
  });
  assert.equal(proposal.status, 'proposed');
  assert.deepEqual(
    { date: proposal.date, start: proposal.start, end: proposal.end, court: proposal.court },
    { date: '2026-12-02', start: '16:00', end: '17:30', court: 'C1' },
  );
});

test('a court booked at the only compatible time is skipped, and the match is pending when none is left', () => {
  const [proposal] = proposeSchedule({
    matches: [{ id: 'm1', teamA: 'p', teamB: 'q' }],
    availability: {
      p: [{ date: '2026-12-02', start: '16:00', end: '17:30' }],
      q: [{ date: '2026-12-02', start: '16:00', end: '17:30' }],
    },
    courts: [{ id: 'C1', busy: [{ date: '2026-12-02', start: '16:00', end: '17:30' }] }],
    durationMinutes: 90,
    stepMinutes: 30,
  });
  assert.equal(proposal.status, 'pending');
  assert.equal(proposal.reason, 'no_court');
});

test('a pair with no entered availability gets pending, not a time', () => {
  const [proposal] = proposeSchedule({
    matches: [{ id: 'm1', teamA: 'p', teamB: 'q' }],
    availability: { p: [], q: [{ date: '2026-12-02', start: '16:00', end: '20:00' }] },
    courts: COURTS,
    durationMinutes: 90,
    stepMinutes: 30,
  });
  assert.equal(proposal.status, 'pending');
  assert.equal(proposal.reason, 'no_common_time');
});

test('a pair never gets two proposed matches at overlapping times', () => {
  // Three hours fit two 90-minute matches back to back for pair p; intervals are half-open.
  const window = [{ date: '2026-12-02', start: '16:00', end: '19:00' }];
  const [first, second] = proposeSchedule({
    matches: [
      { id: 'm1', teamA: 'p', teamB: 'q' },
      { id: 'm2', teamA: 'p', teamB: 'r' },
    ],
    availability: { p: window, q: window, r: window },
    courts: COURTS,
    durationMinutes: 90,
    stepMinutes: 30,
  });
  assert.equal(first.status, 'proposed');
  assert.equal(first.start, '16:00');
  assert.equal(second.status, 'proposed');
  assert.equal(second.start, '17:30');
});

test('a time already confirmed for a pair is not proposed again to that pair', () => {
  const window = [{ date: '2026-12-02', start: '16:00', end: '19:00' }];
  const [proposal] = proposeSchedule({
    matches: [{ id: 'm1', teamA: 'p', teamB: 'q' }],
    availability: { p: window, q: window },
    courts: COURTS,
    durationMinutes: 90,
    stepMinutes: 30,
    teamBusy: { p: [{ date: '2026-12-02', start: '16:00', end: '17:30' }] },
  });
  assert.equal(proposal.status, 'proposed');
  assert.equal(proposal.start, '17:30');
});

// Availability input from a player: ranges must sit inside the tournament dates.
const TOURNAMENT = { startDate: '2026-12-01', endDate: '2026-12-03' };

test('valid ranges inside the tournament dates are accepted', () => {
  const result = validateAvailabilityRanges(
    [{ date: '2026-12-02', start: '16:00', end: '20:00' }],
    TOURNAMENT,
  );
  assert.equal(result.ok, true);
  assert.deepEqual(result.ranges, [{ date: '2026-12-02', start: '16:00', end: '20:00' }]);
});

test('a range that ends before it starts is refused', () => {
  const result = validateAvailabilityRanges([{ date: '2026-12-02', start: '20:00', end: '16:00' }], TOURNAMENT);
  assert.equal(result.ok, false);
});

test('a range outside the tournament dates is refused', () => {
  const result = validateAvailabilityRanges([{ date: '2026-12-09', start: '16:00', end: '17:00' }], TOURNAMENT);
  assert.equal(result.ok, false);
});

test('malformed times are refused', () => {
  const result = validateAvailabilityRanges([{ date: '2026-12-02', start: '4pm', end: '17:00' }], TOURNAMENT);
  assert.equal(result.ok, false);
});

test('a pair is owned by a client whose normalized phone matches one of its players', () => {
  assert.equal(pairOwnsPhone('5491155551234', ['5491177778888', '5491155551234']), true);
  assert.equal(pairOwnsPhone('5491100000000', ['5491177778888', '5491155551234']), false);
});

test('an empty phone never owns a pair', () => {
  assert.equal(pairOwnsPhone('', ['', '']), false);
});

// Manual draw: the admin orders a tied group. It resolves the tie only when it
// covers every member of that group.
test('a manual draw order resolves a tie that covers the whole tied group', () => {
  const results = [
    result('x', 'y', 'x', 2, 0),
    result('y', 'z', 'y', 2, 0),
    result('z', 'x', 'z', 2, 0),
  ];
  const rows = computeZoneStandings(['x', 'y', 'z'], results, ['z', 'x', 'y']);
  assert.deepEqual(rows.map((row) => row.teamId), ['z', 'x', 'y']);
  assert.ok(rows.every((row) => row.needsDraw === false));
});

test('a manual draw order that leaves one tied team out does not resolve the tie', () => {
  const results = [
    result('x', 'y', 'x', 2, 0),
    result('y', 'z', 'y', 2, 0),
    result('z', 'x', 'z', 2, 0),
  ];
  const rows = computeZoneStandings(['x', 'y', 'z'], results, ['z', 'x']);
  assert.ok(rows.every((row) => row.needsDraw === true));
});

test('a manual draw order never overrides a difference that already separates the teams', () => {
  const rows = computeZoneStandings(['x', 'y', 'z'], [
    result('x', 'y', 'x', 2, 0),
    result('y', 'z', 'y', 2, 1),
    result('z', 'x', 'z', 2, 1),
  ], ['y', 'x', 'z']);
  // Set differences: x +1, z 0, y -1. The draw order must not reorder them.
  assert.deepEqual(rows.map((row) => row.teamId), ['x', 'z', 'y']);
});

test('the club day window spans its active slots, with 00:00 read as midnight', () => {
  const { clubDayWindow } = require('../services/tournamentScheduling');
  assert.deepEqual(clubDayWindow([{ startTime: '16:00', endTime: '17:30' }, { startTime: '20:00', endTime: '00:00' }]), { start: '16:00', end: '24:00' });
  assert.equal(clubDayWindow([]), null);
  // Overnight slots (end 00:30) run the day to midnight, not to 23:00.
  assert.deepEqual(
    clubDayWindow([{ startTime: '14:00', endTime: '15:30' }, { startTime: '21:30', endTime: '23:00' }, { startTime: '23:00', endTime: '00:30' }]),
    { start: '14:00', end: '24:00' },
  );
});

test('free time is the window minus the blocks, per tournament date', () => {
  const { freeFromBlocks } = require('../services/tournamentScheduling');
  const window = { start: '16:00', end: '24:00' };
  const day = '2026-12-02';
  assert.deepEqual(freeFromBlocks([day], window, []), [{ date: day, start: '16:00', end: '24:00' }]);
  assert.deepEqual(
    freeFromBlocks([day], window, [{ date: day, start: '17:00', end: '18:00' }, { date: day, start: '23:00', end: '23:30' }]),
    [
      { date: day, start: '16:00', end: '17:00' },
      { date: day, start: '18:00', end: '23:00' },
      { date: day, start: '23:30', end: '24:00' },
    ],
  );
  // Overlapping blocks merge, and a block before the window changes nothing inside it.
  assert.deepEqual(
    freeFromBlocks([day], window, [{ date: day, start: '15:00', end: '16:30' }, { date: day, start: '16:00', end: '17:00' }]),
    [{ date: day, start: '17:00', end: '24:00' }],
  );
  assert.deepEqual(freeFromBlocks(['2026-12-03'], window, [{ date: day, start: '16:00', end: '24:00' }]), [{ date: '2026-12-03', start: '16:00', end: '24:00' }]);
});


test('zone standings break a games-difference tie by games won', () => {
  // Every team: 1 win, 3 sets won, 3 lost, game difference 0.
  // Games won: A 11, C 11, B 10. Only the games-won tiebreak separates B from A and C.
  const results = [
    { teamA: 'A', teamB: 'B', winner: 'A', setsA: 2, setsB: 1, gamesA: 6, gamesB: 4 },
    { teamA: 'B', teamB: 'C', winner: 'B', setsA: 2, setsB: 1, gamesA: 6, gamesB: 4 },
    { teamA: 'C', teamB: 'A', winner: 'C', setsA: 2, setsB: 1, gamesA: 7, gamesB: 5 },
  ];
  const standings = computeZoneStandings(['A', 'B', 'C'], results, ['B', 'A', 'C']);
  assert.deepEqual(standings.map((row) => row.teamId), ['A', 'C', 'B']);
  assert.equal(standings[0].gamesWon, 11);
  assert.equal(standings[2].gamesWon, 10);
});

test('a person registered as a pair in two categories is never proposed two matches at the same time', () => {
  // Team t1 (category 1) and team t3 (category 2) share player "ana".
  const window = [{ date: '2026-12-02', start: '16:00', end: '19:00' }];
  const results = proposeSchedule({
    matches: [
      { id: 'cat1', teamA: 't1', teamB: 't2' },
      { id: 'cat2', teamA: 't3', teamB: 't4' },
    ],
    availability: { t1: window, t2: window, t3: window, t4: window },
    courts: [{ id: 'C1', busy: [] }, { id: 'C2', busy: [] }],
    durationMinutes: 90,
    stepMinutes: 30,
    playersOf: { t1: ['ana', 'bea'], t2: ['cy', 'dan'], t3: ['ana', 'eva'], t4: ['fer', 'gus'] },
  });
  const [first, second] = results;
  assert.equal(first.status, 'proposed');
  assert.equal(second.status, 'proposed');
  assert.notEqual(first.start, second.start);
});

test('without shared players the two categories can use the same time on two courts', () => {
  const window = [{ date: '2026-12-02', start: '16:00', end: '18:00' }];
  const results = proposeSchedule({
    matches: [
      { id: 'cat1', teamA: 't1', teamB: 't2' },
      { id: 'cat2', teamA: 't3', teamB: 't4' },
    ],
    availability: { t1: window, t2: window, t3: window, t4: window },
    courts: [{ id: 'C1', busy: [] }, { id: 'C2', busy: [] }],
    durationMinutes: 90,
    stepMinutes: 30,
    playersOf: { t1: ['a', 'b'], t2: ['c', 'd'], t3: ['e', 'f'], t4: ['g', 'h'] },
  });
  assert.equal(results[0].start, results[1].start);
  assert.notEqual(results[0].court, results[1].court);
});
