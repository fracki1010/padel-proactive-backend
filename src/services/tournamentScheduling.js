'use strict';

// Pure tournament scheduling logic: zone fixtures, zone standings, playoff
// crossings and the proposal of match times. No I/O: every input is passed in,
// so every rule can be tested with fixed data.
//
// Intervals are half-open: [start, end). Two intervals that only touch do not
// overlap, so a 16:00-17:30 match frees the court for a 17:30 match.

const PLAYOFF_ZONES = ['A', 'B', 'C', 'D'];
const EIGHT_ZONES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

const fail = (error) => ({ ok: false, error });
const pad = (value) => String(value).padStart(2, '0');
const toMinutes = (time) => {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
};
const toClock = (minutes) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
// Absolute minutes since the epoch, so intervals on different days never collide.
const dayStamp = (date) => {
  const [year, month, day] = date.split('-').map(Number);
  return Date.UTC(year, month - 1, day) / 60000;
};
const absolute = (date, time) => dayStamp(date) + toMinutes(time);
const overlaps = (a, b) => a.start < b.end && b.start < a.end;
const byDateThenStart = (a, b) =>
  a.date === b.date ? toMinutes(a.start) - toMinutes(b.start) : a.date < b.date ? -1 : 1;

// T1 — zone fixtures. Teams are split in equal zones; every pair in a zone meets once.
// Default zone sizes: the first zones get the base size and the last zones get one
// extra team, so 11 teams in 3 zones are 3-4-4. An explicit list must match the
// zone count and add up to the team count.
const zoneSizesFor = (teamCount, zoneCount, zoneSizes) => {
  if (zoneSizes === undefined || zoneSizes === null) {
    const base = Math.floor(teamCount / zoneCount);
    const extra = teamCount % zoneCount;
    return Array.from({ length: zoneCount }, (_, index) => (index >= zoneCount - extra ? base + 1 : base));
  }
  if (!Array.isArray(zoneSizes) || zoneSizes.length !== zoneCount) {
    return fail('Indicá un tamaño por zona.');
  }
  if (!zoneSizes.every((size) => Number.isInteger(size) && size >= 2)) {
    return fail('Cada zona necesita al menos dos parejas.');
  }
  if (zoneSizes.reduce((sum, size) => sum + size, 0) !== teamCount) {
    return fail('Los tamaños de zona no suman la cantidad de parejas.');
  }
  return zoneSizes;
};

const buildZoneFixtures = (teamIds, zoneCount, zoneSizes) => {
  if (!Number.isInteger(zoneCount) || zoneCount < 1 || zoneCount > 26) {
    return fail('Cantidad de zonas inválida.');
  }
  if (teamIds.length === 0) return fail('Las parejas no se reparten en zonas iguales.');
  const sizes = zoneSizesFor(teamIds.length, zoneCount, zoneSizes);
  if (sizes && sizes.ok === false) return sizes;
  if (!Array.isArray(sizes)) return fail('Tamaños de zona inválidos.');
  if (sizes.some((size) => size < 2)) return fail('Cada zona necesita al menos dos parejas.');

  const zones = [];
  let offset = 0;
  for (let index = 0; index < zoneCount; index += 1) {
    const size = sizes[index];
    const ids = teamIds.slice(offset, offset + size);
    offset += size;
    const matches = [];
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) matches.push([ids[i], ids[j]]);
    }
    zones.push({ name: String.fromCharCode(65 + index), teamIds: ids, matches });
  }
  return { ok: true, zones };
};

// Every pair of teams plays once, in list order.
const roundRobinPairs = (ids) => {
  const pairs = [];
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) pairs.push([ids[i], ids[j]]);
  }
  return pairs;
};

// Seeded distribution: teams in seed order fill the zones row by row, alternating the
// direction each row (1 -> A, 2 -> B, then 3 -> B, 4 -> A...), so the best seeds land in
// different zones. A zone that reaches its size is skipped.
const serpentineGroups = (orderedIds, sizes) => {
  const groups = sizes.map(() => []);
  const indexes = sizes.map((_, index) => index);
  let next = 0;
  for (let row = 0; next < orderedIds.length; row += 1) {
    const order = row % 2 === 0 ? indexes : [...indexes].reverse();
    for (const zone of order) {
      if (next >= orderedIds.length) break;
      if (groups[zone].length < sizes[zone]) {
        groups[zone].push(orderedIds[next]);
        next += 1;
      }
    }
  }
  return groups;
};

// Zones from ready-made groups of team ids (names A, B, ...; round robin inside each).
const zonesFromGroups = (groups) => ({
  ok: true,
  zones: groups.map((ids, index) => ({
    name: String.fromCharCode(65 + index),
    teamIds: ids,
    matches: roundRobinPairs(ids),
  })),
});

// Admin move: takes one team out of its zone and into another. `zones` maps zone
// name to its ordered team ids; the result is a new map. Zones keep at least two teams.
const moveTeamBetweenZones = (zones, teamId, toZone) => {
  let fromZone = null;
  for (const [name, ids] of zones) if (ids.includes(teamId)) fromZone = name;
  if (fromZone === null) return fail('La pareja no está en ninguna zona.');
  if (!zones.has(toZone)) return fail('La zona de destino no existe.');
  if (fromZone === toZone) return fail('La pareja ya está en esa zona.');

  const next = new Map([...zones].map(([name, ids]) => [name, [...ids]]));
  next.set(fromZone, next.get(fromZone).filter((id) => id !== teamId));
  next.get(toZone).push(teamId);
  if (next.get(fromZone).length < 2) return fail('La zona de origen quedaría con menos de dos parejas.');
  return { ok: true, zones: next, fromZone, toZone };
};

// T1 (rounds format) — zones of four. Round one is A (first against second) and
// B (third against fourth). The crossing matches X and Y need the round-one
// results, so they are built by crossingsFromRoundOne once both are decided.
const ROUNDS_ZONE_SIZE = 4;

const buildRoundsZoneFixtures = (teamIds, zoneCount) => {
  if (!Number.isInteger(zoneCount) || zoneCount < 1 || zoneCount > 26) {
    return fail('Cantidad de zonas inválida.');
  }
  if (teamIds.length !== zoneCount * ROUNDS_ZONE_SIZE) {
    return fail('El formato de rondas necesita zonas de cuatro parejas.');
  }
  const zones = [];
  for (let index = 0; index < zoneCount; index += 1) {
    const ids = teamIds.slice(index * ROUNDS_ZONE_SIZE, (index + 1) * ROUNDS_ZONE_SIZE);
    zones.push({
      name: String.fromCharCode(65 + index),
      teamIds: ids,
      roundOne: [[ids[0], ids[1]], [ids[2], ids[3]]],
    });
  }
  return { ok: true, zones };
};

// T1 (rounds format) — the crossing matches of a zone. X is the winner of match A
// against the loser of match B; Y is the loser of A against the winner of B.
const crossingsFromRoundOne = (resultA, resultB) => {
  const split = (result) => {
    if (!result || (result.winner !== result.teamA && result.winner !== result.teamB)) return null;
    const loser = result.winner === result.teamA ? result.teamB : result.teamA;
    return { winner: result.winner, loser };
  };
  const a = split(resultA);
  const b = split(resultB);
  if (!a || !b) return fail('Faltan resultados de la primera ronda.');
  return { ok: true, pairs: [[a.winner, b.loser], [a.loser, b.winner]] };
};

// T2 — standings. Order: wins, set difference, game difference (only when every
// result carries game scores). A row that still ties with another needs a draw.
// `drawOrder` is the admin's manual order for tied teams. It only breaks ties
// that no criterion separates, and it resolves a tie only when it covers every
// member of that tied group.
const computeZoneStandings = (teamIds, results, drawOrder = []) => {
  const rows = new Map(
    teamIds.map((teamId) => [
      teamId,
      { teamId, played: 0, wins: 0, losses: 0, setsWon: 0, setsLost: 0, gamesWon: 0, gamesLost: 0, gamesKnown: true },
    ]),
  );

  for (const result of results) {
    const a = rows.get(result.teamA);
    const b = rows.get(result.teamB);
    if (!a || !b || !result.winner) continue;

    a.played += 1;
    b.played += 1;
    if (result.winner === result.teamA) {
      a.wins += 1;
      b.losses += 1;
    } else if (result.winner === result.teamB) {
      b.wins += 1;
      a.losses += 1;
    }

    a.setsWon += result.setsA;
    a.setsLost += result.setsB;
    b.setsWon += result.setsB;
    b.setsLost += result.setsA;

    if (result.gamesA == null || result.gamesB == null) {
      a.gamesKnown = false;
      b.gamesKnown = false;
    } else {
      a.gamesWon += result.gamesA;
      a.gamesLost += result.gamesB;
      b.gamesWon += result.gamesB;
      b.gamesLost += result.gamesA;
    }
  }

  const standings = [...rows.values()].map((row) => ({
    teamId: row.teamId,
    played: row.played,
    wins: row.wins,
    losses: row.losses,
    setsWon: row.setsWon,
    setsLost: row.setsLost,
    setDiff: row.setsWon - row.setsLost,
    gameDiff: row.gamesKnown ? row.gamesWon - row.gamesLost : null,
    gamesWon: row.gamesKnown ? row.gamesWon : null,
  }));

  const drawIndex = (teamId) => drawOrder.indexOf(teamId);
  standings.sort((x, y) => {
    if (x.wins !== y.wins) return y.wins - x.wins;
    if (x.setDiff !== y.setDiff) return y.setDiff - x.setDiff;
    if (x.gameDiff !== null && y.gameDiff !== null && x.gameDiff !== y.gameDiff) {
      return y.gameDiff - x.gameDiff;
    }
    if (x.gamesWon !== null && y.gamesWon !== null && x.gamesWon !== y.gamesWon) {
      return y.gamesWon - x.gamesWon;
    }
    const xDraw = drawIndex(x.teamId);
    const yDraw = drawIndex(y.teamId);
    if (xDraw !== -1 && yDraw !== -1) return xDraw - yDraw;
    return 0;
  });

  const tieKey = (row) => `${row.wins}|${row.setDiff}|${row.gameDiff}|${row.gamesWon}`;
  const groups = new Map();
  for (const row of standings) {
    if (!groups.has(tieKey(row))) groups.set(tieKey(row), []);
    groups.get(tieKey(row)).push(row.teamId);
  }
  const resolved = (key) => {
    const members = groups.get(key);
    return members.length > 1 && members.every((teamId) => drawIndex(teamId) !== -1);
  };
  return standings.map((row) => {
    const key = tieKey(row);
    const tied = groups.get(key).length > 1;
    return { ...row, needsDraw: tied && !resolved(key) };
  });
};

// T3 — playoff crossings. Only the eight-team playoff of four zones is defined.
const playoffCrossings = (qualifiers) => {
  const byZone = new Map(qualifiers.map((entry) => [entry.zone, entry]));
  const complete = qualifiers.length === 4 && PLAYOFF_ZONES.every((zone) => byZone.has(zone));
  if (!complete) {
    return fail('El playoff necesita 8 clasificados: cuatro zonas (A a D) con dos clasificados cada una.');
  }
  const [a, b, c, d] = PLAYOFF_ZONES.map((zone) => byZone.get(zone));
  return {
    ok: true,
    pairs: [
      [a.first, c.second],
      [b.first, d.second],
      [c.first, a.second],
      [d.first, b.second],
    ],
  };
};

// Eight zones of two: zone i meets zone i+4. First of one zone plays second of the other,
// in both directions, so the sixteen qualifiers are paired exactly once each.
const playoffCrossingsEight = (qualifiers) => {
  const byZone = new Map(qualifiers.map((entry) => [entry.zone, entry]));
  const complete = qualifiers.length === 8 && EIGHT_ZONES.every((zone) => byZone.has(zone));
  if (!complete) {
    return fail('El octavos de ocho zonas necesita 16 clasificados: ocho zonas (A a H) con dos clasificados cada una.');
  }
  const zones = EIGHT_ZONES.map((zone) => byZone.get(zone));
  // Neighbouring zones meet first vs first (A-B, C-D, E-F, G-H), then second vs second in the same pairs.
  const pairs = [];
  for (let i = 0; i < 8; i += 2) pairs.push([zones[i].first, zones[i + 1].first]);
  for (let i = 0; i < 8; i += 2) pairs.push([zones[i].second, zones[i + 1].second]);
  return { ok: true, pairs };
};

// T3 (octavos) — sixteen pairs from four zones of four. First and second follow the
// quarterfinal pattern; third and fourth cross among themselves in the same pattern.
// Each qualifier carries `placements`: its zone's four teams in final order.
const playoffCrossingsSixteen = (qualifiers) => {
  const byZone = new Map(qualifiers.map((entry) => [entry.zone, entry.placements]));
  const complete = qualifiers.length === 4 && PLAYOFF_ZONES.every((zone) => byZone.get(zone)?.length === 4);
  if (!complete) {
    return fail('La llave de octavos necesita 16 clasificados: cuatro zonas (A a D) con cuatro parejas cada una.');
  }
  const [a, b, c, d] = PLAYOFF_ZONES.map((zone) => byZone.get(zone));
  const pairs = [];
  for (const rank of [0, 2]) {
    pairs.push(
      [a[rank], c[rank + 1]],
      [b[rank], d[rank + 1]],
      [c[rank], a[rank + 1]],
      [d[rank], b[rank + 1]],
    );
  }
  return { ok: true, pairs };
};

// T4 — availability. Overlapping or touching ranges on the same day become one.
const mergeRanges = (ranges) => {
  const byDate = new Map();
  for (const range of ranges) {
    if (!byDate.has(range.date)) byDate.set(range.date, []);
    byDate.get(range.date).push([toMinutes(range.start), toMinutes(range.end)]);
  }

  const merged = [];
  for (const date of [...byDate.keys()].sort()) {
    const spans = byDate.get(date).sort((x, y) => x[0] - y[0]);
    let current = null;
    for (const [start, end] of spans) {
      if (current && start <= current[1]) {
        current[1] = Math.max(current[1], end);
      } else {
        if (current) merged.push({ date, start: current[0], end: current[1] });
        current = [start, end];
      }
    }
    if (current) merged.push({ date, start: current[0], end: current[1] });
  }
  return merged
    .filter((span) => span.end > span.start)
    .map((span) => ({ date: span.date, start: toClock(span.start), end: toClock(span.end) }));
};

// T5 — the time both pairs are free.
const intersectRanges = (rangesA, rangesB) => {
  const left = mergeRanges(rangesA);
  const right = mergeRanges(rangesB);
  const shared = [];
  for (const l of left) {
    for (const r of right) {
      if (l.date !== r.date) continue;
      const start = Math.max(toMinutes(l.start), toMinutes(r.start));
      const end = Math.min(toMinutes(l.end), toMinutes(r.end));
      if (end > start) shared.push({ date: l.date, start: toClock(start), end: toClock(end) });
    }
  }
  return shared.sort(byDateThenStart);
};

// Availability sent by a player. Every range is checked against the tournament
// dates; a bad range refuses the whole save so nothing half-valid is stored.
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
// A range may end at 24:00 (end of day); it can never start there.
const CLOCK_END = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGES = 60;

const validateAvailabilityRanges = (ranges, { startDate, endDate }) => {
  if (!Array.isArray(ranges) || ranges.length > MAX_RANGES) {
    return fail('Enviá hasta 60 franjas horarias.');
  }
  for (const range of ranges) {
    if (!DATE.test(range?.date) || !CLOCK.test(range?.start) || !CLOCK_END.test(range?.end)) {
      return fail('Cada franja necesita fecha YYYY-MM-DD y horas HH:MM.');
    }
    if (range.date < startDate || range.date > endDate) {
      return fail('Las franjas deben caer dentro de las fechas del torneo.');
    }
    if (toMinutes(range.start) >= toMinutes(range.end)) {
      return fail('La hora de inicio debe ser anterior a la de fin.');
    }
  }
  return { ok: true, ranges: mergeRanges(ranges) };
};

// The club's day window: the span of its active time slots. A slot that ends at or
// before its start runs past midnight, so the day runs to 24:00. Tournament matches
// never cross midnight (the same rule the manual pick applies), so the post-midnight
// part of such a slot only counts for matches that end by 24:00. Returns null when
// the club has no active slot.
const clubDayWindow = (slots) => {
  if (!slots.length) return null;
  const startMinutes = Math.min(...slots.map((slot) => toMinutes(slot.startTime)));
  const endOf = (slot) => {
    const end = toMinutes(slot.endTime);
    return end <= toMinutes(slot.startTime) ? 24 * 60 : end;
  };
  const endMinutes = Math.max(...slots.map(endOf));
  return { start: toClock(startMinutes), end: toClock(endMinutes) };
};

// Free time of one player: the club day window on every tournament date, minus the
// blocks that player entered. Blocks outside the window change nothing.
const freeFromBlocks = (dates, dayWindow, blocks) => {
  const windowStart = toMinutes(dayWindow.start);
  const windowEnd = toMinutes(dayWindow.end);
  const free = [];
  for (const date of dates) {
    const dayBlocks = mergeRanges(blocks.filter((block) => block.date === date))
      .map((block) => [toMinutes(block.start), toMinutes(block.end)])
      .sort((x, y) => x[0] - y[0]);
    let cursor = windowStart;
    for (const [blockStart, blockEnd] of dayBlocks) {
      const stop = Math.min(blockStart, windowEnd);
      if (stop > cursor) free.push({ date, start: toClock(cursor), end: toClock(stop) });
      cursor = Math.max(cursor, blockEnd);
    }
    if (windowEnd > cursor) free.push({ date, start: toClock(cursor), end: toClock(windowEnd) });
  }
  return free;
};

// A pair belongs to a client when the client's normalized phone matches one of
// its players. Empty phones never match.
const pairOwnsPhone = (clientPhone, playerPhones) =>
  Boolean(clientPhone) && playerPhones.some((phone) => phone && phone === clientPhone);

// T6 — proposal. Matches are placed in order, each at the earliest common time
// on the first court that is free. A pair never gets two overlapping matches.
// A match with no fitting time or court is returned as pending, never guessed.
// playersOf (optional): teamId -> player keys. Busy time is kept per player, so a person
// registered in two categories of the same tournament is never proposed two matches at once.
const proposeSchedule = ({ matches, availability, courts, durationMinutes, stepMinutes = 30, teamBusy = {}, playersOf = {} }) => {
  const courtBusy = new Map(
    courts.map((court) => [
      court.id,
      court.busy.map((slot) => ({ start: absolute(slot.date, slot.start), end: absolute(slot.date, slot.end) })),
    ]),
  );
  const keysOf = (teamId) => playersOf[teamId] || [teamId];
  // Busy time per player key. A pair's busy time is the union of its players' lists.
  const playerBusy = new Map();
  const listOf = (key) => {
    if (!playerBusy.has(key)) playerBusy.set(key, []);
    return playerBusy.get(key);
  };
  // Times a pair already has (confirmed matches) count as busy before any proposal.
  for (const [teamId, slots] of Object.entries(teamBusy)) {
    for (const key of keysOf(teamId)) {
      for (const slot of slots) listOf(key).push({ start: absolute(slot.date, slot.start), end: absolute(slot.date, slot.end) });
    }
  }
  const busyOf = (teamId) => keysOf(teamId).flatMap((key) => listOf(key));
  const occupy = (teamId, span) => keysOf(teamId).forEach((key) => listOf(key).push(span));

  return matches.map((match) => {
    const shared = intersectRanges(availability[match.teamA] || [], availability[match.teamB] || []);
    const candidates = [];
    for (const window of shared) {
      for (let start = toMinutes(window.start); start + durationMinutes <= toMinutes(window.end); start += stepMinutes) {
        candidates.push({ date: window.date, start: toClock(start), end: toClock(start + durationMinutes) });
      }
    }
    candidates.sort(byDateThenStart);

    let pairHadFreeTime = false;
    for (const candidate of candidates) {
      const span = {
        start: absolute(candidate.date, candidate.start),
        end: absolute(candidate.date, candidate.end),
      };
      const pairFree =
        !busyOf(match.teamA).some((slot) => overlaps(slot, span)) &&
        !busyOf(match.teamB).some((slot) => overlaps(slot, span));
      if (!pairFree) continue;
      pairHadFreeTime = true;

      const court = courts.find((item) => !courtBusy.get(item.id).some((slot) => overlaps(slot, span)));
      if (!court) continue;

      courtBusy.get(court.id).push(span);
      occupy(match.teamA, span);
      occupy(match.teamB, span);
      return { id: match.id, status: 'proposed', date: candidate.date, start: candidate.start, end: candidate.end, court: court.id };
    }

    return { id: match.id, status: 'pending', reason: pairHadFreeTime ? 'no_court' : 'no_common_time' };
  });
};

// Planilla numbering: consecutive numbers from `first`. With byRound, bracket matches
// are numbered in round order, then position.
const numberMatches = (documents, first, { byRound = false } = {}) => {
  const ordered = byRound
    ? [...documents].sort((x, y) => x.round - y.round || x.position - y.position)
    : documents;
  ordered.forEach((doc, index) => { doc.number = first + index; });
  return documents;
};

// Blocked ranges for each date: the complement of the times the pair CAN play that
// day. A date with no available window is blocked all day. Blocks run 00:00-24:00.
const blocksFromAvailable = (dates, availableByDate) => {
  const blocks = [];
  for (const date of dates) {
    const windows = (availableByDate[date] || [])
      .map((range) => [toMinutes(range.start), toMinutes(range.end)])
      .sort((x, y) => x[0] - y[0]);
    let cursor = 0;
    for (const [start, end] of windows) {
      if (start > cursor) blocks.push({ date, start: toClock(cursor), end: toClock(start) });
      cursor = Math.max(cursor, end);
    }
    if (cursor < 24 * 60) blocks.push({ date, start: toClock(cursor), end: toClock(24 * 60) });
  }
  return blocks;
};

module.exports = {
  blocksFromAvailable,
  numberMatches,
  zoneSizesFor,
  serpentineGroups,
  zonesFromGroups,
  roundRobinPairs,
  moveTeamBetweenZones,
  buildZoneFixtures,
  buildRoundsZoneFixtures,
  crossingsFromRoundOne,
  computeZoneStandings,
  playoffCrossings,
  playoffCrossingsSixteen,
  playoffCrossingsEight,
  mergeRanges,
  intersectRanges,
  proposeSchedule,
  validateAvailabilityRanges,
  pairOwnsPhone,
  clubDayWindow,
  freeFromBlocks,
};
