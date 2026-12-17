'use strict';

// Zone phase, playoff crossings, player availability and automatic match
// proposal for tournaments. Pure rules live in tournamentScheduling.js; this
// file reads and writes the database and calls those rules.

const { planFormats } = require('./tournamentPlanner');
const Tournament = require('../models/tournament.model');
const TournamentCategory = require('../models/tournamentCategory.model');
const TournamentTeam = require('../models/tournamentTeam.model');
const TournamentMatch = require('../models/tournamentMatch.model');
const TournamentZoneMatch = require('../models/tournamentZoneMatch.model');
const TournamentAvailability = require('../models/tournamentAvailability.model');
const Booking = require('../models/booking.model');
const FixedBooking = require('../models/fixedBooking.model');
const SlotLock = require('../models/slotLock.model');
const TimeSlot = require('../models/timeSlot.model');
const ClientAccount = require('../models/clientAccount.model');
const { normalizePhone } = require('../utils/identityNormalization');
const { toUtcDate } = require('./tournamentBlocking.service');
const {
  buildZoneFixtures,
  buildRoundsZoneFixtures,
  crossingsFromRoundOne,
  playoffCrossingsSixteen,
  playoffCrossingsEight,
  computeZoneStandings,
  playoffCrossings,
  intersectRanges,
  proposeSchedule,
  validateAvailabilityRanges,
  blocksFromAvailable,
  pairOwnsPhone,
  clubDayWindow,
  freeFromBlocks,
  numberMatches,
  roundRobinPairs,
  moveTeamBetweenZones,
  zoneSizesFor,
  serpentineGroups,
  zonesFromGroups,
} = require('./tournamentScheduling');
const { categoryPoints, aggregateRanking, pairKey, proposeSeeds, playerKey } = require('./tournamentCircuit');
const { resolveSets } = require('./tournamentSets');
const Court = require('../models/court.model');

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const STEP_MINUTES = 30;
const FULL_DAY = { start: '00:00', end: '24:00' };
const LOCKED = 'El torneo está finalizado o cancelado; no admite cambios.';

const ok = (status, data, extra = {}) => ({ ok: true, status, data, ...extra });
const fail = (status, error, extra = {}) => ({ ok: false, status, error, ...extra });
const plain = (doc) => (doc && typeof doc.toObject === 'function' ? doc.toObject() : doc);
const idOf = (value) => (value && value._id ? String(value._id) : String(value));
const toMinutes = (time) => {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
};
const toClock = (minutes) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const dateOnly = (value) => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));

const dayList = (start, end) => {
  const days = [];
  for (let day = new Date(`${start}T00:00:00Z`); day <= new Date(`${end}T00:00:00Z`); day.setUTCDate(day.getUTCDate() + 1)) {
    days.push(day.toISOString().slice(0, 10));
  }
  return days;
};

const loadTournament = async (companyId, id) => {
  if (!OBJECT_ID.test(String(id))) return null;
  return Tournament.findOne({ _id: id, companyId });
};

const loadCategory = async (companyId, tournamentId, categoryId) => {
  if (!OBJECT_ID.test(String(categoryId))) return null;
  return TournamentCategory.findOne({ _id: categoryId, companyId, tournament: tournamentId });
};

const overlaps = (a, b) => a.start < b.end && b.start < a.end;
const span = (date, start, end) => ({ start: `${date}T${start}`, end: `${date}T${end}` });

// Occupancy of every tournament court across the tournament dates, as
// { courtId: [{ date, start, end }] }. Counts bookings, fixed turns, active
// locks, legacy scheduled matches, other in-progress tournaments on the same
// courts (whole day) and this tournament's confirmed matches.
const courtOccupancy = async (companyId, tournament) => {
  const courts = (tournament.courts || []).map(String);
  const first = dateOnly(tournament.startDate);
  const last = dateOnly(tournament.endDate);
  const days = dayList(first, last);
  const busy = new Map(courts.map((id) => [id, []]));
  const add = (courtId, date, slot) =>
    busy.get(String(courtId))?.push({ id: slot.id, date, start: slot.start, end: slot.end });

  const [bookings, fixed, locks, legacy, others, zoneConfirmed, playoffConfirmed] = await Promise.all([
    Booking.find({ companyId, court: { $in: courts }, date: { $gte: toUtcDate(first), $lte: toUtcDate(last) }, status: { $ne: 'cancelado' } }).select('court date timeSlot').lean(),
    FixedBooking.find({ companyId, court: { $in: courts }, status: 'active' }).select('court timeSlot weekday').lean(),
    SlotLock.find({ companyId, courtId: { $in: courts }, expiresAt: { $gt: new Date() }, date: { $gte: toUtcDate(first), $lte: toUtcDate(last) } }).select('courtId slotId date').lean(),
    TournamentMatch.find({ companyId, court: { $in: courts }, date: { $gte: first, $lte: last }, timeSlot: { $ne: null } }).select('court date timeSlot').lean(),
    Tournament.find({ companyId, _id: { $ne: tournament._id }, status: 'in_progress', startDate: { $lte: last }, endDate: { $gte: first }, courts: { $in: courts } }).select('startDate endDate courts').lean(),
    TournamentZoneMatch.find({ companyId, tournament: tournament._id, scheduleStatus: 'confirmed', court: { $ne: null } }).select('_id court date startTime endTime teamA teamB').lean(),
    TournamentMatch.find({ companyId, tournament: tournament._id, scheduleStatus: 'confirmed', court: { $ne: null } }).select('_id court date startTime endTime teamA teamB').lean(),
  ]);

  const slotIds = new Set([...bookings, ...fixed, ...locks, ...legacy].map((row) => String(row.timeSlot ?? row.slotId)));
  const slots = await TimeSlot.find({ companyId, _id: { $in: [...slotIds] } }).select('startTime endTime').lean();
  const slotById = new Map(slots.map((slot) => [String(slot._id), { start: slot.startTime, end: slot.endTime }]));

  for (const booking of bookings) {
    const slot = slotById.get(String(booking.timeSlot));
    if (slot) add(booking.court, dateOnly(booking.date), slot);
  }
  for (const turn of fixed) {
    const slot = slotById.get(String(turn.timeSlot));
    if (!slot) continue;
    for (const day of days) {
      if (new Date(`${day}T00:00:00Z`).getUTCDay() === turn.weekday) add(turn.court, day, slot);
    }
  }
  for (const lock of locks) {
    const slot = slotById.get(String(lock.slotId));
    if (slot) add(lock.courtId, dateOnly(lock.date), slot);
  }
  for (const match of legacy) {
    const slot = slotById.get(String(match.timeSlot));
    if (slot) add(match.court, match.date, slot);
  }
  for (const other of others) {
    const shared = (other.courts || []).map(String).filter((id) => courts.includes(id));
    const overlapDays = dayList(
      dateOnly(other.startDate) > first ? dateOnly(other.startDate) : first,
      dateOnly(other.endDate) < last ? dateOnly(other.endDate) : last,
    );
    for (const courtId of shared) for (const day of overlapDays) add(courtId, day, FULL_DAY);
  }
  for (const match of [...zoneConfirmed, ...playoffConfirmed]) {
    add(match.court, match.date, { id: String(match._id), start: match.startTime, end: match.endTime });
  }

  return { courts, busy, confirmed: [...zoneConfirmed, ...playoffConfirmed] };
};

// Confirmed times per pair, from matches that already have a court and time.
const pairBusyFrom = (confirmed, excludeId) => {
  const busy = {};
  for (const match of confirmed) {
    if (String(match._id) === String(excludeId)) continue;
    for (const teamId of [match.teamA, match.teamB].filter(Boolean).map(String)) {
      (busy[teamId] ||= []).push({ date: match.date, start: match.startTime, end: match.endTime });
    }
  }
  return busy;
};

const conflictsWith = (slots, candidate) =>
  slots.some((slot) => overlaps(span(slot.date, slot.start, slot.end), span(candidate.date, candidate.start, candidate.end)));

// Standings per zone, built from played zone matches.
const zoneStandingsOf = async (companyId, tournamentId, categoryId) => {
  const [matches, teams, category] = await Promise.all([
    TournamentZoneMatch.find({ companyId, tournament: tournamentId, category: categoryId }).sort({ zone: 1, _id: 1 }).lean(),
    TournamentTeam.find({ companyId, tournament: tournamentId, category: categoryId, status: 'registered' }).select('name').lean(),
    TournamentCategory.findOne({ _id: categoryId, companyId }).select('zoneDraws').lean(),
  ]);
  const draws = category?.zoneDraws || {};
  const names = new Map(teams.map((team) => [String(team._id), team.name]));

  const zones = new Map();
  for (const match of matches) {
    if (!zones.has(match.zone)) zones.set(match.zone, { teamIds: new Set(), results: [], total: 0, played: 0 });
    const zone = zones.get(match.zone);
    zone.teamIds.add(String(match.teamA));
    zone.teamIds.add(String(match.teamB));
    zone.total += 1;
    if (match.status === 'played') {
      zone.played += 1;
      zone.results.push({
        teamA: String(match.teamA),
        teamB: String(match.teamB),
        winner: String(match.winner),
        setsA: match.setsA,
        setsB: match.setsB,
        gamesA: match.gamesA,
        gamesB: match.gamesB,
      });
    }
  }

  return [...zones.entries()].map(([name, zone]) => {
    const rows = computeZoneStandings([...zone.teamIds], zone.results, draws[name] || []).map((row, index) => ({
      ...row,
      teamName: names.get(row.teamId) || 'Por definir',
      position: index + 1,
    }));
    return { name, complete: zone.played === zone.total, total: zone.total, standings: rows };
  });
};

// Admin records the manual draw order for one zone. Only zone letters A to Z,
// only teams of that zone, and never after the playoff has been built.
async function setZoneDraw({ companyId, tournamentId, categoryId, zone, order }) {
  const tournament = await loadTournament(companyId, tournamentId);
  if (!tournament) return fail(404, 'Torneo no encontrado.');
  const category = await loadCategory(companyId, tournamentId, categoryId);
  if (!category) return fail(404, 'Categoría no encontrada.');
  if (tournament.status !== 'in_progress') return fail(409, 'El torneo debe estar en curso para registrar un sorteo.');
  if (await TournamentMatch.exists({ companyId, category: categoryId })) {
    return fail(409, 'La llave ya está armada; el sorteo quedó cerrado.');
  }
  if (!/^[A-Z]$/.test(String(zone))) return fail(400, 'La zona debe ser una letra de la A a la Z.');

  const standings = await zoneStandingsOf(companyId, tournamentId, categoryId);
  const target = standings.find((item) => item.name === zone);
  if (!target) return fail(404, 'Zona no encontrada.');
  const zoneTeams = new Set(target.standings.map((row) => row.teamId));
  const ids = Array.isArray(order) ? order.map(String) : [];
  if (ids.length < 2 || new Set(ids).size !== ids.length || !ids.every((id) => zoneTeams.has(id))) {
    return fail(400, 'El orden del sorteo debe listar parejas distintas de esa zona.');
  }

  await TournamentCategory.updateOne({ _id: categoryId, companyId }, { $set: { [`zoneDraws.${zone}`]: ids } });
  return ok(200, { zone, order: ids });
}

// T8 — generate zones from the registered teams of one category.
async function generateZones({ companyId, tournamentId, categoryId, zoneSizes }) {
  const tournament = await loadTournament(companyId, tournamentId);
  if (!tournament) return fail(404, 'Torneo no encontrado.');
  const category = await loadCategory(companyId, tournamentId, categoryId);
  if (!category) return fail(404, 'Categoría no encontrada.');
  if (tournament.status !== 'in_progress') return fail(409, 'El torneo debe estar en curso para armar zonas.');
  if (!tournament.zoneCount) return fail(400, 'Elegí la cantidad de zonas antes de armarlas.');

  const playedOrPlayoff = await Promise.all([
    TournamentZoneMatch.exists({ companyId, category: categoryId, status: 'played' }),
    TournamentMatch.exists({ companyId, category: categoryId }),
  ]);
  if (playedOrPlayoff.some(Boolean)) {
    return fail(409, 'Ya hay resultados o llave en esta categoría; no se pueden rearmar las zonas.');
  }

  const teams = await TournamentTeam.find({ companyId, tournament: tournamentId, category: categoryId, status: 'registered' }).sort({ createdAt: 1, _id: 1 }).lean();
  const teamIds = teams.map((team) => String(team._id));
  const rounds = tournament.zoneFormat === 'rounds';
  if (rounds && zoneSizes !== undefined && zoneSizes !== null) {
    return fail(400, 'Con formato de rondas todas las zonas son de cuatro parejas.');
  }
  // Seeded teams (admin-set `seed`) go first and are spread across the zones, round robin only.
  const seeded = !rounds && teams.some((team) => Number.isInteger(team.seed));
  let fixtures;
  if (rounds) {
    fixtures = buildRoundsZoneFixtures(teamIds, tournament.zoneCount);
  } else if (seeded) {
    const sizes = zoneSizesFor(teamIds.length, tournament.zoneCount, zoneSizes);
    if (!Array.isArray(sizes)) return fail(400, sizes.error);
    const ordered = [...teams].sort((a, b) => {
      if (Number.isInteger(a.seed) && Number.isInteger(b.seed)) return a.seed - b.seed;
      if (Number.isInteger(a.seed)) return -1;
      if (Number.isInteger(b.seed)) return 1;
      return 0;
    });
    const groups = serpentineGroups(ordered.map((team) => String(team._id)), sizes);
    fixtures = zonesFromGroups(groups);
  } else {
    fixtures = buildZoneFixtures(teamIds, tournament.zoneCount, zoneSizes);
  }
  if (!fixtures.ok) return fail(400, fixtures.error);

  // Rounds format: only the first two matches of each zone exist now; the crossings are
  // created once both are played (see createRoundTwoIfReady).
  const firstMatches = (zone) => (rounds ? zone.roundOne : zone.matches);
  await TournamentZoneMatch.deleteMany({ companyId, category: categoryId });
  const documents = fixtures.zones.flatMap((zone) =>
    firstMatches(zone).map(([teamA, teamB]) => ({ companyId, tournament: tournamentId, category: categoryId, zone: zone.name, round: 1, teamA, teamB })),
  );
  await TournamentZoneMatch.insertMany(numberMatches(documents, 1));
  return ok(200, { zones: fixtures.zones.map((zone) => ({ name: zone.name, teamIds: zone.teamIds, matches: firstMatches(zone).length })) });
}

async function getZones({ companyId, tournamentId, categoryId }) {
  const category = await loadCategory(companyId, tournamentId, categoryId);
  if (!category) return fail(404, 'Categoría no encontrada.');
  const [zones, matches, playoff] = await Promise.all([
    zoneStandingsOf(companyId, tournamentId, categoryId),
    TournamentZoneMatch.find({ companyId, category: categoryId }).sort({ zone: 1, _id: 1 }).lean(),
    TournamentMatch.find({ companyId, category: categoryId, teamA: { $ne: null }, teamB: { $ne: null } })
      .sort({ round: 1, position: 1 })
      .lean(),
  ]);
  return ok(200, { zones, matches, playoff });
}

// Highest planilla number used by the zone matches of a category (0 when none).
const lastZoneNumber = async (companyId, categoryId) => {
  const matches = await TournamentZoneMatch.find({ companyId, category: categoryId }).lean();
  return Math.max(0, ...matches.map((match) => match.number || 0));
};

// Rounds format: once both round-one matches of a zone are played, create its two
// crossing matches (X and Y). The existence check makes a second call a no-op.
async function createRoundTwoIfReady({ companyId, tournamentId, categoryId, zone }) {
  const [roundOne, roundTwoExists] = await Promise.all([
    TournamentZoneMatch.find({ companyId, category: categoryId, zone, round: 1 }).sort({ _id: 1 }).lean(),
    TournamentZoneMatch.exists({ companyId, category: categoryId, zone, round: 2 }),
  ]);
  if (roundOne.length !== 2 || roundOne.some((match) => match.status !== 'played') || roundTwoExists) return;

  const toResult = (match) => ({ teamA: String(match.teamA), teamB: String(match.teamB), winner: String(match.winner) });
  const crossings = crossingsFromRoundOne(toResult(roundOne[0]), toResult(roundOne[1]));
  if (!crossings.ok) return;
  const first = (await lastZoneNumber(companyId, categoryId)) + 1;
  await TournamentZoneMatch.insertMany(numberMatches(
    crossings.pairs.map(([teamA, teamB]) => ({ companyId, tournament: tournamentId, category: categoryId, zone, round: 2, teamA, teamB })),
    first,
  ));
}

// Set-by-set input when `sets` is sent; otherwise the totals form (setsA/setsB and
// optional games), kept for matches recorded before set detail existed.
const scoreZoneInput = (input) => {
  if (input.sets !== undefined) {
    const resolved = resolveSets(input.sets);
    if (!resolved.ok) return resolved;
    return { ok: true, setsA: resolved.setsA, setsB: resolved.setsB, gamesA: resolved.gamesA, gamesB: resolved.gamesB, sets: resolved.sets };
  }
  const { setsA, setsB, gamesA = null, gamesB = null } = input;
  const isCount = (value) => Number.isInteger(value) && value >= 0 && value <= 9;
  if (!isCount(setsA) || !isCount(setsB)) return { ok: false, error: 'Los sets deben ser enteros entre 0 y 9.' };
  if (setsA === setsB) return { ok: false, error: 'Un partido de padel no puede terminar empatado.' };
  if ((gamesA === null) !== (gamesB === null)) return { ok: false, error: 'Cargá los juegos de las dos parejas o de ninguna.' };
  if (gamesA !== null && (!Number.isInteger(gamesA) || !Number.isInteger(gamesB) || gamesA < 0 || gamesB < 0)) {
    return { ok: false, error: 'Los juegos deben ser enteros positivos.' };
  }
  return { ok: true, setsA, setsB, gamesA, gamesB, sets: [] };
};

// Zone result: sets decide the winner, games are optional (game-difference tie-break).
async function recordZoneResult({ companyId, tournamentId, categoryId, matchId, input = {} }) {
  const tournament = await loadTournament(companyId, tournamentId);
  if (!tournament) return fail(404, 'Torneo no encontrado.');
  if (['finished', 'cancelled'].includes(tournament.status)) return fail(409, LOCKED);
  const match = await TournamentZoneMatch.findOne({ _id: matchId, companyId, category: categoryId, tournament: tournamentId });
  if (!match) return fail(404, 'Partido de zona no encontrado.');
  const playoffExists = await TournamentMatch.exists({ companyId, category: categoryId });
  if (playoffExists) return fail(409, 'La llave ya está armada; los resultados de zona quedaron cerrados.');

  const scored = scoreZoneInput(input);
  if (!scored.ok) return fail(400, scored.error);
  const { setsA, setsB, gamesA, gamesB, sets } = scored;

  const updated = await TournamentZoneMatch.findOneAndUpdate(
    { _id: match._id, companyId },
    {
      setsA,
      setsB,
      gamesA,
      gamesB,
      sets,
      status: 'played',
      winner: setsA > setsB ? match.teamA : match.teamB,
    },
    { new: true, runValidators: true },
  );
  if (tournament.zoneFormat === 'rounds' && match.round === 1) {
    await createRoundTwoIfReady({ companyId, tournamentId, categoryId, zone: match.zone });
  }
  return ok(200, updated);
}

// Which player slot (1 or 2) the client's phone belongs to in this pair.
const mySlot = (phone, team) => (normalizePhone(team.player1Phone) === phone ? 1 : 2);

// Phase label for a playoff round, the same reading the public schedule uses.
const playoffPhase = (round, bracketSize) => {
  const total = Math.log2(bracketSize || 1);
  if (round === total) return 'Final';
  if (round === total - 1) return 'Semifinal';
  if (round === total - 2) return 'Cuartos de final';
  if (round === total - 3) return 'Octavos de final';
  return `Ronda ${round}`;
};

// Scheduled (proposed or confirmed) matches that involve the given pairs.
async function matchesOfTeams(companyId, tournamentId, teamIds) {
  const filter = {
    companyId,
    tournament: tournamentId,
    scheduleStatus: { $in: ['proposed', 'confirmed'] },
    $or: [{ teamA: { $in: teamIds } }, { teamB: { $in: teamIds } }],
  };
  const [zone, playoff] = await Promise.all([
    TournamentZoneMatch.find(filter).lean(),
    TournamentMatch.find(filter).lean(),
  ]);
  const categories = await TournamentCategory.find({ companyId, _id: { $in: playoff.map((match) => match.category) } })
    .select('bracketSize')
    .lean();
  const bracketOf = new Map(categories.map((category) => [String(category._id), category.bracketSize]));
  const shape = (match, phase) => ({
    id: String(match._id),
    phase,
    teamA: String(match.teamA),
    teamB: String(match.teamB),
    date: match.date,
    startTime: match.startTime,
    endTime: match.endTime,
    court: match.court ? String(match.court) : null,
    scheduleStatus: match.scheduleStatus,
  });
  return [
    ...zone.map((match) => shape(match, `Zona ${match.zone}`)),
    ...playoff.map((match) => shape(match, playoffPhase(match.round, bracketOf.get(String(match.category))))),
  ];
}

// Free time of every pair that has both players' blocks saved: the intersection of
// the two players' free time. With missingAsFree, a player who has not saved anything
// counts as free all club day, and the team is reported in `unverified`.
async function pairFreeRanges(companyId, tournament, teamIds, { missingAsFree = false, unverified = new Set() } = {}) {
  const filter = { companyId, tournament: tournament._id };
  if (teamIds) filter.team = { $in: teamIds };
  const [records, slots] = await Promise.all([
    TournamentAvailability.find(filter).lean(),
    TimeSlot.find({ companyId, isActive: true }).select('startTime endTime').lean(),
  ]);
  const window = clubDayWindow(slots);
  if (!window) return new Map();

  const dates = dayList(dateOnly(tournament.startDate), dateOnly(tournament.endDate));
  const freeAllDay = freeFromBlocks(dates, window, []);
  const byTeam = new Map();
  for (const record of records) {
    const key = String(record.team);
    if (!byTeam.has(key)) byTeam.set(key, {});
    byTeam.get(key)[record.player] = freeFromBlocks(dates, window, record.ranges.map((range) => ({ date: range.date, start: range.start, end: range.end })));
  }

  const free = new Map();
  for (const teamId of teamIds ? teamIds.map(String) : byTeam.keys()) {
    const players = byTeam.get(teamId) || {};
    if (!players[1] || !players[2]) {
      if (!missingAsFree) continue;
      unverified.add(teamId);
    }
    free.set(teamId, intersectRanges(players[1] || freeAllDay, players[2] || freeAllDay));
  }
  return free;
}

// T8 — playoff from the top two of every zone, in the reference crossings.
async function generatePlayoff({ companyId, tournamentId, categoryId }) {
  const tournament = await loadTournament(companyId, tournamentId);
  if (!tournament) return fail(404, 'Torneo no encontrado.');
  const category = await loadCategory(companyId, tournamentId, categoryId);
  if (!category) return fail(404, 'Categoría no encontrada.');
  if (tournament.status !== 'in_progress') return fail(409, 'El torneo debe estar en curso para armar la llave.');

  const zones = await zoneStandingsOf(companyId, tournamentId, categoryId);
  if (zones.length === 0) return fail(409, 'Todavía no hay zonas armadas.');
  if (!zones.every((zone) => zone.complete)) return fail(409, 'Faltan resultados de zona.');
  const rounds = tournament.zoneFormat === 'rounds';
  if (rounds && zones.some((zone) => zone.total !== 4)) return fail(409, 'Faltan partidos de la segunda ronda de zona.');
  const tied = zones.find((zone) => zone.standings.slice(0, rounds ? 4 : 2).some((row) => row.needsDraw));
  if (tied) return fail(409, `Hay un empate sin resolver en la zona ${tied.name}; no se puede armar la llave.`);

  const twoPerZone = zones.map((zone) => ({ zone: zone.name, first: zone.standings[0].teamId, second: zone.standings[1].teamId }));
  const eightZones = !rounds && zones.length === 8;
  const crossings = rounds
    ? playoffCrossingsSixteen(zones.map((zone) => ({ zone: zone.name, placements: zone.standings.map((row) => row.teamId) })))
    : eightZones ? playoffCrossingsEight(twoPerZone) : playoffCrossings(twoPerZone);
  if (!crossings.ok) return fail(400, crossings.error);
  const bracketSize = rounds || eightZones ? 16 : 8;

  const existing = await TournamentMatch.exists({ companyId, category: categoryId });
  if (existing) return fail(409, 'Esta categoría ya tiene llave.');

  const documents = [];
  crossings.pairs.forEach(([teamA, teamB], position) => {
    documents.push({ companyId, tournament: tournamentId, category: categoryId, round: 1, position, teamA, teamB, status: 'ready' });
  });
  for (let round = 2; round <= Math.log2(bracketSize); round += 1) {
    const count = bracketSize / 2 ** round;
    for (let position = 0; position < count; position += 1) {
      documents.push({ companyId, tournament: tournamentId, category: categoryId, round, position, status: 'pending' });
    }
  }
  await TournamentMatch.insertMany(numberMatches(documents, (await lastZoneNumber(companyId, categoryId)) + 1, { byRound: true }));
  await TournamentCategory.findOneAndUpdate({ _id: categoryId, companyId }, { bracketSize, status: 'active', bracketStale: false });
  return ok(200, { bracketSize, crossings: crossings.pairs });
}

// The client's own pairs in this tournament: a pair is theirs when one of its
// players has the same normalized phone as their account.
async function listMyPairs({ companyId, tournamentId, clientAccountId }) {
  const tournament = await loadTournament(companyId, tournamentId);
  if (!tournament) return fail(404, 'Torneo no encontrado.');
  const client = await ClientAccount.findOne({ _id: clientAccountId, companyId }).select('phone').lean();
  const phone = normalizePhone(client?.phone || '');
  const teams = await TournamentTeam.find({ companyId, tournament: tournamentId, status: 'registered' }).select('name category player1Phone player2Phone').lean();
  const mine = teams.filter((team) => pairOwnsPhone(phone, [normalizePhone(team.player1Phone), normalizePhone(team.player2Phone)]));
  const mineIds = mine.map((team) => team._id);
  const [records, slots, categories, matches, courts, teamNames] = await Promise.all([
    TournamentAvailability.find({ companyId, tournament: tournamentId, team: { $in: mineIds } }).lean(),
    TimeSlot.find({ companyId, isActive: true }).select('startTime endTime').lean(),
    TournamentCategory.find({ companyId, _id: { $in: mine.map((team) => team.category) } }).select('name').lean(),
    matchesOfTeams(companyId, tournamentId, mineIds),
    Court.find({ companyId }).select('name').lean(),
    TournamentTeam.find({ companyId, tournament: tournamentId }).select('name').lean(),
  ]);
  const categoryName = new Map(categories.map((category) => [String(category._id), category.name]));
  const courtName = new Map(courts.map((court) => [String(court._id), court.name]));
  const nameOfTeam = new Map(teamNames.map((team) => [String(team._id), team.name]));

  return ok(200, {
    pairs: mine.map((team) => {
      const teamId = String(team._id);
      const slot = mySlot(phone, team);
      const own = records.find((record) => String(record.team) === teamId && record.player === slot);
      const partner = records.find((record) => String(record.team) === teamId && record.player === (slot === 1 ? 2 : 1));
      return {
        teamId,
        name: team.name,
        category: categoryName.get(String(team.category)) || '',
        player: slot,
        unavailable: own ? own.ranges.map((range) => ({ date: range.date, start: range.start, end: range.end })) : [],
        ownSaved: Boolean(own),
        partnerSaved: Boolean(partner),
        clubWindow: clubDayWindow(slots),
        matches: matches
          .filter((match) => match.teamA === teamId || match.teamB === teamId)
          .map((match) => ({
            id: match.id,
            phase: match.phase,
            date: match.date,
            startTime: match.startTime,
            endTime: match.endTime,
            court: courtName.get(match.court) || 'Cancha',
            opponent: nameOfTeam.get(match.teamA === teamId ? match.teamB : match.teamA) || 'Por definir',
            status: match.scheduleStatus,
          })),
      };
    }),
    matchDurationMinutes: tournament.matchDurationMinutes,
  });
}

async function saveMyAvailability({ companyId, tournamentId, clientAccountId, teamId, input = {} }) {
  const tournament = await loadTournament(companyId, tournamentId);
  if (!tournament) return fail(404, 'Torneo no encontrado.');
  if (!['draft', 'in_progress'].includes(tournament.status)) return fail(409, LOCKED);
  const team = OBJECT_ID.test(String(teamId))
    ? await TournamentTeam.findOne({ _id: teamId, companyId, tournament: tournamentId, status: 'registered' }).lean()
    : null;
  if (!team) return fail(404, 'Pareja no encontrada.');

  const client = await ClientAccount.findOne({ _id: clientAccountId, companyId }).select('phone').lean();
  const phone = normalizePhone(client?.phone || '');
  if (!pairOwnsPhone(phone, [normalizePhone(team.player1Phone), normalizePhone(team.player2Phone)])) {
    return fail(403, 'No tenés permiso para editar esta pareja.');
  }

  const validated = validateAvailabilityRanges(input.ranges, {
    startDate: dateOnly(tournament.startDate),
    endDate: dateOnly(tournament.endDate),
  });
  if (!validated.ok) return fail(400, validated.error);

  const slot = mySlot(phone, team);
  await TournamentAvailability.findOneAndUpdate(
    { companyId, tournament: tournamentId, team: team._id, player: slot },
    { ranges: validated.ranges },
    { upsert: true, new: true, runValidators: true },
  );
  return ok(200, { teamId: String(team._id), player: slot, unavailable: validated.ranges });
}

// Admin view of a pair's blocked times, one list per player slot (1 and 2).
async function getTeamAvailabilityForAdmin({ companyId, tournamentId, teamId }) {
  const tournament = await loadTournament(companyId, tournamentId);
  if (!tournament) return fail(404, 'Torneo no encontrado.');
  const team = OBJECT_ID.test(String(teamId))
    ? await TournamentTeam.findOne({ _id: teamId, companyId, tournament: tournamentId, status: 'registered' }).lean()
    : null;
  if (!team) return fail(404, 'Pareja no encontrada.');
  const records = await TournamentAvailability.find({ companyId, tournament: tournamentId, team: team._id }).lean();
  const ranges = (player) => records.find((record) => record.player === player)?.ranges || [];
  return ok(200, { teamId: String(team._id), players: { 1: ranges(1), 2: ranges(2) } });
}

// Admin writes when one player slot CAN play, per tournament date. `days` lists the
// playable windows of each date; a date left out (or with no window) is blocked all
// day. The stored record keeps the blocked complement, the same shape the player uses.
async function saveTeamAvailabilityForAdmin({ companyId, tournamentId, teamId, player, input = {} }) {
  const tournament = await loadTournament(companyId, tournamentId);
  if (!tournament) return fail(404, 'Torneo no encontrado.');
  if (!['draft', 'in_progress'].includes(tournament.status)) return fail(409, LOCKED);
  if (![1, 2].includes(Number(player))) return fail(400, 'El jugador debe ser 1 o 2.');
  const team = OBJECT_ID.test(String(teamId))
    ? await TournamentTeam.findOne({ _id: teamId, companyId, tournament: tournamentId, status: 'registered' }).lean()
    : null;
  if (!team) return fail(404, 'Pareja no encontrada.');

  const bounds = { startDate: dateOnly(tournament.startDate), endDate: dateOnly(tournament.endDate) };
  const dates = dayList(bounds.startDate, bounds.endDate);
  const days = Array.isArray(input.days) ? input.days : [];
  const windows = days.flatMap((day) => (Array.isArray(day?.available) ? day.available.map((range) => ({ date: day?.date, start: range?.start, end: range?.end })) : []));
  const checked = validateAvailabilityRanges(windows, bounds);
  if (!checked.ok) return fail(400, checked.error);

  const availableByDate = {};
  for (const window of windows) (availableByDate[window.date] ||= []).push(window);
  const validated = validateAvailabilityRanges(blocksFromAvailable(dates, availableByDate), bounds);
  if (!validated.ok) return fail(400, validated.error);

  await TournamentAvailability.findOneAndUpdate(
    { companyId, tournament: tournamentId, team: team._id, player: Number(player) },
    { ranges: validated.ranges },
    { upsert: true, new: true, runValidators: true },
  );
  return ok(200, { teamId: String(team._id), player: Number(player), unavailable: validated.ranges });
}

// Automatic proposal for every match that still lacks a confirmed time.
async function proposeForTournament({ companyId, tournamentId }) {
  const tournament = await loadTournament(companyId, tournamentId);
  if (!tournament) return fail(404, 'Torneo no encontrado.');
  if (tournament.status !== 'in_progress') return fail(409, 'El torneo debe estar en curso para proponer horarios.');
  if (!(tournament.courts || []).length) return fail(400, 'Asigná canchas al torneo antes de proponer horarios.');

  const [zoneMatches, playoffMatches, occupancy, tournamentTeams] = await Promise.all([
    TournamentZoneMatch.find({ companyId, tournament: tournamentId, scheduleStatus: { $ne: 'confirmed' }, status: 'pending' }).sort({ zone: 1, _id: 1 }).lean(),
    TournamentMatch.find({ companyId, tournament: tournamentId, status: 'ready', scheduleStatus: { $ne: 'confirmed' } }).sort({ round: 1, position: 1 }).lean(),
    courtOccupancy(companyId, tournament),
    // Every category of the tournament: a person in two categories shares one busy time.
    TournamentTeam.find({ companyId, tournament: tournamentId, status: 'registered' }).lean(),
  ]);
  const playersOf = Object.fromEntries(tournamentTeams.map((team) => [
    String(team._id),
    [
      playerKey(team.player1UserId, team.player1Name, team.player1Phone),
      playerKey(team.player2UserId, team.player2Name, team.player2Phone),
    ],
  ]));

  const entries = [
    ...zoneMatches.map((match) => ({ kind: 'zone', doc: match })),
    ...playoffMatches.map((match) => ({ kind: 'playoff', doc: match })),
  ];
  const teamIds = [...new Set(entries.flatMap(({ doc }) => [String(doc.teamA), String(doc.teamB)]))];
  const unverified = new Set();
  const availability = Object.fromEntries(
    await pairFreeRanges(companyId, tournament, teamIds, { missingAsFree: true, unverified }),
  );
  let unverifiedProposed = 0;

  const results = proposeSchedule({
    matches: entries.map(({ kind, doc }) => ({ id: `${kind}:${doc._id}`, teamA: String(doc.teamA), teamB: String(doc.teamB) })),
    availability,
    courts: occupancy.courts.map((id) => ({ id, busy: occupancy.busy.get(id) || [] })),
    durationMinutes: tournament.matchDurationMinutes,
    stepMinutes: STEP_MINUTES,
    teamBusy: pairBusyFrom(occupancy.confirmed),
    playersOf,
  });

  const pending = [];
  for (let index = 0; index < entries.length; index += 1) {
    const { kind, doc } = entries[index];
    const result = results[index];
    const Model = kind === 'zone' ? TournamentZoneMatch : TournamentMatch;
    if (result.status === 'proposed') {
      if (unverified.has(String(doc.teamA)) || unverified.has(String(doc.teamB))) unverifiedProposed += 1;
      await Model.updateOne({ _id: doc._id, companyId }, {
        scheduleStatus: 'proposed',
        date: result.date,
        startTime: result.start,
        endTime: result.end,
        court: result.court,
      });
    } else {
      await Model.updateOne({ _id: doc._id, companyId }, { scheduleStatus: 'pending', date: null, startTime: null, endTime: null, court: null });
      pending.push({ kind, matchId: String(doc._id), reason: result.reason });
    }
  }
  const proposed = results.filter((result) => result.status === 'proposed').length;
  // Every category of the tournament in one list, so the admin sees the whole day at once.
  const categories = await TournamentCategory.find({ companyId, tournament: tournamentId }).select('name').lean();
  const categoryName = new Map(categories.map((category) => [String(category._id), category.name]));
  const teamName = new Map(tournamentTeams.map((team) => [String(team._id), team.name]));
  const courtNames = new Map((await Court.find({ companyId, _id: { $in: tournament.courts || [] } }).select('name').lean()).map((court) => [String(court._id), court.name]));
  const schedule = entries.map(({ kind, doc }, index) => {
    const result = results[index];
    return {
      kind,
      matchId: String(doc._id),
      category: categoryName.get(String(doc.category)) || '',
      teamA: teamName.get(String(doc.teamA)) || '',
      teamB: teamName.get(String(doc.teamB)) || '',
      status: result.status,
      date: result.date || null,
      start: result.start || null,
      end: result.end || null,
      court: result.court || null,
      courtName: courtNames.get(String(result.court)) || '',
      reason: result.reason || null,
    };
  });
  return ok(200, { proposed, pending, unverified: unverifiedProposed, schedule });
}

const findScheduled = async (companyId, tournamentId, kind, matchId) => {
  if (!OBJECT_ID.test(String(matchId))) return null;
  const Model = kind === 'zone' ? TournamentZoneMatch : TournamentMatch;
  return Model.findOne({ _id: matchId, companyId, tournament: tournamentId });
};

// Admin confirms a proposed time. It is checked again against current occupancy:
// a booking made after the proposal turns the match back into pending.
async function confirmMatch({ companyId, tournamentId, kind, matchId }) {
  const tournament = await loadTournament(companyId, tournamentId);
  if (!tournament) return fail(404, 'Torneo no encontrado.');
  if (tournament.status !== 'in_progress') return fail(409, 'El torneo debe estar en curso para confirmar horarios.');
  if (!['zone', 'playoff'].includes(kind)) return fail(400, 'Tipo de partido inválido.');
  const doc = await findScheduled(companyId, tournamentId, kind, matchId);
  if (!doc) return fail(404, 'Partido no encontrado.');
  if (doc.scheduleStatus !== 'proposed') return fail(409, 'Solo se confirman horarios propuestos.');

  const occupancy = await courtOccupancy(companyId, tournament);
  const candidate = { date: doc.date, start: doc.startTime, end: doc.endTime };
  const courtSlots = (occupancy.busy.get(String(doc.court)) || []).filter((slot) => slot.id !== String(doc._id));
  const pairs = pairBusyFrom(occupancy.confirmed, doc._id);
  if (conflictsWith(courtSlots, candidate) || conflictsWith(pairs[String(doc.teamA)] || [], candidate) || conflictsWith(pairs[String(doc.teamB)] || [], candidate)) {
    const Model = kind === 'zone' ? TournamentZoneMatch : TournamentMatch;
    await Model.updateOne({ _id: doc._id, companyId }, { scheduleStatus: 'pending', date: null, startTime: null, endTime: null, court: null });
    return fail(409, 'El horario ya no está libre; el partido quedó pendiente para que lo resuelvas.');
  }

  const Model = kind === 'zone' ? TournamentZoneMatch : TournamentMatch;
  const updated = await Model.findOneAndUpdate({ _id: doc._id, companyId }, { scheduleStatus: 'confirmed' }, { new: true });
  return ok(200, updated);
}

// Admin picks a day, time and court by hand, for a pending or proposed match.
// The court and the pairs' confirmed times are still checked; a pair's free time
// is only a warning, since the admin decides.
async function pickMatchTime({ companyId, tournamentId, kind, matchId, input = {} }) {
  const tournament = await loadTournament(companyId, tournamentId);
  if (!tournament) return fail(404, 'Torneo no encontrado.');
  if (tournament.status !== 'in_progress') return fail(409, 'El torneo debe estar en curso para programar partidos.');
  if (!['zone', 'playoff'].includes(kind)) return fail(400, 'Tipo de partido inválido.');
  const doc = await findScheduled(companyId, tournamentId, kind, matchId);
  if (!doc) return fail(404, 'Partido no encontrado.');
  if (doc.status === 'played') return fail(409, 'El partido ya se jugó.');

  const { date, startTime, court } = input;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || date < dateOnly(tournament.startDate) || date > dateOnly(tournament.endDate)) {
    return fail(400, 'La fecha debe estar dentro del rango del torneo.');
  }
  if (!CLOCK.test(String(startTime))) return fail(400, 'La hora debe usar el formato HH:MM.');
  if (!(tournament.courts || []).map(String).includes(String(court))) return fail(400, 'La cancha no pertenece al torneo.');
  const endMinutes = toMinutes(startTime) + tournament.matchDurationMinutes;
  if (endMinutes > 24 * 60) return fail(400, 'El partido termina después de medianoche.');
  const candidate = { date, start: startTime, end: toClock(endMinutes) };

  const occupancy = await courtOccupancy(companyId, tournament);
  const pairs = pairBusyFrom(occupancy.confirmed, doc._id);
  const courtSlots = (occupancy.busy.get(String(court)) || []).filter((slot) => slot.id !== String(doc._id));
  if (conflictsWith(courtSlots, candidate) || conflictsWith(pairs[String(doc.teamA)] || [], candidate) || conflictsWith(pairs[String(doc.teamB)] || [], candidate)) {
    return fail(409, 'La cancha o una de las parejas ya está ocupada en ese horario.');
  }

  const availability = await pairFreeRanges(companyId, tournament, [doc.teamA, doc.teamB]);
  const shared = availability.get(String(doc.teamA)) || [];
  const covered = shared.some(
    (window) => window.date === date && toMinutes(window.start) <= toMinutes(startTime) && endMinutes <= toMinutes(window.end),
  );

  const Model = kind === 'zone' ? TournamentZoneMatch : TournamentMatch;
  const updated = await Model.findOneAndUpdate(
    { _id: doc._id, companyId },
    { date, startTime, endTime: candidate.end, court, scheduleStatus: 'confirmed' },
    { new: true, runValidators: true },
  );
  return ok(200, {
    match: updated,
    warning: covered ? null : 'El horario queda fuera de la disponibilidad de una de las parejas.',
  });
}

// Admin move of one pair to another zone. Both zones are rebuilt as round robin, so the
// move is refused once either zone has a played or scheduled match, or a bracket exists.
async function moveTeamToZone({ companyId, tournamentId, categoryId, teamId, toZone }) {
  const tournament = await loadTournament(companyId, tournamentId);
  if (!tournament) return fail(404, 'Torneo no encontrado.');
  const category = await loadCategory(companyId, tournamentId, categoryId);
  if (!category) return fail(404, 'Categoría no encontrada.');
  if (tournament.zoneFormat === 'rounds') return fail(409, 'Solo se pueden mover parejas en formato round-robin.');
  if ((await TournamentMatch.countDocuments({ companyId, category: categoryId })) > 0) {
    return fail(409, 'La categoría ya tiene llave; no se pueden mover parejas entre zonas.');
  }

  const matches = (await TournamentZoneMatch.find({ companyId, category: categoryId }).lean()).sort(
    (x, y) => String(x.zone).localeCompare(String(y.zone)) || String(x._id).localeCompare(String(y._id)),
  );
  const zones = new Map();
  for (const match of matches) {
    if (!zones.has(match.zone)) zones.set(match.zone, []);
    for (const id of [String(match.teamA), String(match.teamB)]) {
      if (!zones.get(match.zone).includes(id)) zones.get(match.zone).push(id);
    }
  }
  const plan = moveTeamBetweenZones(zones, String(teamId), String(toZone));
  if (!plan.ok) return fail(400, plan.error);

  const affected = [plan.fromZone, plan.toZone];
  const involved = matches.filter((match) => affected.includes(match.zone));
  if (involved.some((match) => match.status === 'played' || match.scheduleStatus !== 'unscheduled')) {
    return fail(409, 'Las zonas de origen y destino tienen partidos jugados o programados; no se puede mover la pareja.');
  }

  // Keep the planilla numbers the two zones held; extra matches continue after the highest.
  const pool = involved.map((match) => match.number || 0).sort((a, b) => a - b);
  let next = Math.max(0, ...matches.map((match) => match.number || 0));
  await TournamentZoneMatch.deleteMany({ companyId, category: categoryId, zone: { $in: affected } });
  const documents = [];
  for (const zone of affected) {
    for (const [teamA, teamB] of roundRobinPairs(plan.zones.get(zone))) {
      documents.push({ companyId, tournament: tournamentId, category: categoryId, zone, round: 1, teamA, teamB });
    }
  }
  documents.forEach((doc, index) => {
    doc.number = index < pool.length ? pool[index] : (next += 1);
  });
  await TournamentZoneMatch.insertMany(documents);
  return ok(200, { moved: String(teamId), from: plan.fromZone, to: plan.toZone });
}

// Admin swap of two first-round bracket slots (match + side A/B). Unplayed matches only.
async function swapBracketSlots({ companyId, tournamentId, categoryId, first, second }) {
  const tournament = await loadTournament(companyId, tournamentId);
  if (!tournament) return fail(404, 'Torneo no encontrado.');
  const category = await loadCategory(companyId, tournamentId, categoryId);
  if (!category) return fail(404, 'Categoría no encontrada.');

  const slots = [first, second];
  if (slots.some((slot) => !slot || !slot.matchId || !['A', 'B'].includes(slot.slot))) {
    return fail(400, 'Indicá partido y lado (A o B) de cada pareja.');
  }
  if (String(first.matchId) === String(second.matchId) && first.slot === second.slot) {
    return fail(400, 'Elegí dos lugares distintos.');
  }
  const ids = [...new Set(slots.map((slot) => String(slot.matchId)))];
  const docs = await TournamentMatch.find({ companyId, category: categoryId, _id: { $in: ids } }).lean();
  if (docs.length !== ids.length) return fail(404, 'Partido no encontrado.');
  if (docs.some((doc) => doc.round !== 1)) return fail(409, 'Solo se pueden cambiar las parejas de la primera ronda.');
  if (docs.some((doc) => doc.status === 'played' || doc.status === 'bye')) {
    return fail(409, 'Hay partidos jugados o con pase directo; no se pueden cambiar.');
  }

  const byId = new Map(docs.map((doc) => [String(doc._id), { ...doc }]));
  const read = (slot) => (slot.slot === 'A' ? byId.get(String(slot.matchId)).teamA : byId.get(String(slot.matchId)).teamB);
  const write = (slot, value) => {
    const doc = byId.get(String(slot.matchId));
    if (slot.slot === 'A') doc.teamA = value;
    else doc.teamB = value;
  };
  const valueFirst = read(first);
  const valueSecond = read(second);
  write(first, valueSecond ?? null);
  write(second, valueFirst ?? null);

  for (const doc of byId.values()) {
    const status = doc.teamA && doc.teamB ? 'ready' : 'pending';
    await TournamentMatch.findOneAndUpdate(
      { _id: doc._id, companyId },
      { $set: { teamA: doc.teamA ?? null, teamB: doc.teamB ?? null, status } },
    );
  }
  return ok(200, { swapped: true });
}

// Club-wide circuit ranking: each category's points per pair, summed over every tournament.
async function circuitRankingOf(companyId) {
  const [tournaments, categories, teams, zoneMatches, bracketMatches] = await Promise.all([
    Tournament.find({ companyId }).lean(),
    TournamentCategory.find({ companyId }).lean(),
    TournamentTeam.find({ companyId, status: 'registered' }).lean(),
    TournamentZoneMatch.find({ companyId }).lean(),
    TournamentMatch.find({ companyId }).lean(),
  ]);
  const scaleByTournament = new Map(tournaments.map((item) => [String(item._id), item.pointsScale]));
  const entries = [];
  for (const category of categories) {
    const id = String(category._id);
    const categoryTeams = teams.filter((team) => String(team.category) === id);
    const points = categoryPoints({
      teams: categoryTeams,
      zoneMatches: zoneMatches.filter((match) => String(match.category) === id),
      bracketMatches: bracketMatches.filter((match) => String(match.category) === id),
      bracketSize: category.bracketSize,
      scale: scaleByTournament.get(String(category.tournament)),
    });
    for (const team of categoryTeams) {
      entries.push({ key: pairKey(team), name: team.name, points: points.get(String(team._id)) || 0 });
    }
  }
  return aggregateRanking(entries);
}

const getCircuitRanking = async ({ companyId }) => ok(200, { rows: await circuitRankingOf(companyId) });

// Seeds proposed from the circuit ranking. Nothing is saved until the admin applies them.
async function seedProposal({ companyId, tournamentId, categoryId }) {
  const tournament = await loadTournament(companyId, tournamentId);
  if (!tournament) return fail(404, 'Torneo no encontrado.');
  const category = await loadCategory(companyId, tournamentId, categoryId);
  if (!category) return fail(404, 'Categoría no encontrada.');
  const teams = await TournamentTeam.find({ companyId, category: categoryId, status: 'registered' }).lean();
  const byKey = new Map((await circuitRankingOf(companyId)).map((row) => [row.key, row]));
  const currentSeed = new Map(teams.map((team) => [String(team._id), team.seed ?? null]));
  const rows = proposeSeeds(teams, byKey).map((row) => ({ ...row, currentSeed: currentSeed.get(row.teamId) }));
  return ok(200, { rows });
}

// Format options for the registered pairs of a category, fitted to the tournament days.
// Read-only: nothing is written. dayMinutes is the playable time per court per day.
async function formatPlan({ companyId, tournamentId, categoryId, dayMinutes = 600 }) {
  const tournament = await loadTournament(companyId, tournamentId);
  if (!tournament) return fail(404, 'Torneo no encontrado.');
  const category = await loadCategory(companyId, tournamentId, categoryId);
  if (!category) return fail(404, 'Categoría no encontrada.');
  const teams = await TournamentTeam.find({ companyId, category: categoryId, status: 'registered' }).lean();
  if (teams.length < 4) return fail(400, 'Hacen falta al menos 4 parejas para comparar formatos.');
  if (!tournament.startDate || !tournament.endDate) return fail(400, 'El torneo necesita fecha de inicio y fin.');
  const days = Math.round((Date.parse(`${tournament.endDate}T00:00:00Z`) - Date.parse(`${tournament.startDate}T00:00:00Z`)) / 86400000) + 1;
  const byKey = new Map((await circuitRankingOf(companyId)).map((row) => [row.key, row]));
  const strengths = proposeSeeds(teams, byKey).map((row) => row.points);
  const plan = planFormats({
    teams: teams.length,
    days,
    courts: (tournament.courts || []).length,
    dayMinutes,
    matchMinutes: tournament.matchDurationMinutes,
    strengths,
  });
  return ok(200, { ...plan, teams: teams.length, dayMinutes });
}

// Saves the admin's seeds. Each team gets one seed; seeds are unique within the category.
async function applySeeds({ companyId, tournamentId, categoryId, seeds }) {
  const tournament = await loadTournament(companyId, tournamentId);
  if (!tournament) return fail(404, 'Torneo no encontrado.');
  const category = await loadCategory(companyId, tournamentId, categoryId);
  if (!category) return fail(404, 'Categoría no encontrada.');
  if (!Array.isArray(seeds) || seeds.length === 0) return fail(400, 'Indicá una semilla por pareja.');
  if (seeds.some((item) => !item || !item.teamId || !Number.isInteger(item.seed) || item.seed < 1)) {
    return fail(400, 'Cada semilla debe ser un entero positivo.');
  }
  const values = seeds.map((item) => item.seed);
  const ids = seeds.map((item) => String(item.teamId));
  if (new Set(values).size !== values.length) return fail(400, 'Las semillas no pueden repetirse.');
  if (new Set(ids).size !== ids.length) return fail(400, 'Una pareja no puede tener dos semillas.');

  const teams = await TournamentTeam.find({ companyId, category: categoryId, status: 'registered' }).lean();
  const known = new Set(teams.map((team) => String(team._id)));
  if (ids.some((id) => !known.has(id))) return fail(400, 'Hay una pareja que no está en la categoría.');

  for (const item of seeds) {
    await TournamentTeam.findOneAndUpdate(
      { _id: item.teamId, companyId, category: categoryId },
      { $set: { seed: item.seed } },
    );
  }
  return ok(200, { applied: seeds.length });
}

module.exports = {
  getCircuitRanking,
  seedProposal,
  formatPlan,
  applySeeds,
  moveTeamToZone,
  swapBracketSlots,
  generateZones,
  getZones,
  recordZoneResult,
  setZoneDraw,
  generatePlayoff,
  listMyPairs,
  saveMyAvailability,
  getTeamAvailabilityForAdmin,
  saveTeamAvailabilityForAdmin,
  proposeForTournament,
  confirmMatch,
  pickMatchTime,
};
