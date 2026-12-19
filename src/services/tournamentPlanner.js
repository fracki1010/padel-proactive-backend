'use strict';

// Format planner: pure, no database. For each zone/bracket option it works out how many
// matchdays the option needs, and keeps only the options that fit the tournament days
// exactly (not more, not fewer). Among those it prefers balanced zones, then more zone
// matches per pair. Availability per pair is checked later by the scheduler.

const { zoneSizesFor, serpentineGroups } = require('./tournamentScheduling');

const isPowerOfTwo = (n) => Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;

// Matches that fit in one day: every court times the matches a court can host.
const slotsPerDay = ({ courts, dayMinutes, matchMinutes }) => {
  if (!(courts > 0 && dayMinutes > 0 && matchMinutes > 0)) return 0;
  return courts * Math.floor(dayMinutes / matchMinutes);
};

// Eliminations from a bracket of `size` teams: one phase per round, first round first.
const PHASE_NAMES = { 1: 'Final', 2: 'Semifinal', 4: 'Cuartos de final', 8: 'Octavos de final' };
const bracketPhases = (size) => {
  const phases = [];
  for (let matches = size / 2; matches >= 1; matches /= 2) {
    phases.push({ name: PHASE_NAMES[matches] ?? `Ronda de ${matches * 2}`, matches });
  }
  return phases;
};

// A phase starts only after the previous one ends. It needs at least ceil(matches / slots)
// days, and at most one day per match.
const withDays = (phases, slots) =>
  phases.map((phase) => ({
    ...phase,
    minDays: slots > 0 ? Math.ceil(phase.matches / slots) : Infinity,
    maxDays: phase.matches,
  }));

// Zone sizes that the generator would produce, with the zone matches of each zone.
const roundRobinZones = (teams, zoneCount) => {
  const sizes = zoneSizesFor(teams, zoneCount);
  if (!Array.isArray(sizes) || sizes.some((size) => size < 2)) return null;
  const matches = sizes.reduce((sum, size) => sum + (size * (size - 1)) / 2, 0);
  return { sizes, matches, matchesPerPair: sizes.map((size) => size - 1) };
};

// Builds one option, or null when this combination is not supported by the app.
const buildOption = ({ teams, zoneCount, format, slots }) => {
  if (format === 'direct') {
    if (!isPowerOfTwo(teams) || teams < 4) return null;
    const bracket = bracketPhases(teams);
    return {
      id: 'direct',
      label: `Llave directa de ${teams}`,
      format: 'direct',
      teams,
      zoneCount: 0,
      zoneSizes: [],
      phases: withDays(bracket, slots),
      matchesPerPairMin: 1,
      matchesPerPairMax: Math.log2(teams),
      zoneSpread: null,
    };
  }

  if (format === 'round_robin') {
    // Playoffs are built for four zones (quarterfinals) and eight zones (octavos) only.
    if (zoneCount !== 4 && zoneCount !== 8) return null;
    const zones = roundRobinZones(teams, zoneCount);
    if (!zones) return null;
    const bracket = bracketPhases(2 * zoneCount);
    return {
      id: `round_robin-${zoneCount}`,
      label: `${zoneCount} zonas, todos contra todos`,
      format: 'round_robin',
      teams,
      zoneCount,
      zoneSizes: zones.sizes,
      phases: withDays([{ name: 'Zonas', matches: zones.matches }, ...bracket], slots),
      matchesPerPairMin: Math.min(...zones.matchesPerPair),
      matchesPerPairMax: Math.max(...zones.matchesPerPair),
      zoneSpread: null,
    };
  }

  if (format === 'rounds') {
    // Four zones of four, two rounds plus crossings, then octavos (16 teams).
    if (zoneCount !== 4 || teams !== 16) return null;
    const phases = [
      { name: 'Zonas, ronda 1', matches: 2 * zoneCount },
      { name: 'Zonas, cruces', matches: 2 * zoneCount },
      ...bracketPhases(16),
    ];
    return {
      id: 'rounds-4',
      label: '4 zonas de 4, con cruces y octavos',
      format: 'rounds',
      teams,
      zoneCount,
      zoneSizes: [4, 4, 4, 4],
      phases: withDays(phases, slots),
      matchesPerPairMin: 2,
      matchesPerPairMax: 2,
      zoneSpread: null,
    };
  }
  return null;
};

// Plain-language description of what the app will build for this option.
const explain = (option) => {
  if (option.format === 'direct') {
    return [
      `Eliminación directa de ${option.teams} parejas, sin fase de zonas.`,
      'Cada partido perdido elimina a la pareja. Las semillas definen el cuadro.',
    ];
  }
  const sentences = [];
  if (option.format === 'round_robin') {
    const crossing = option.zoneCount === 8
      ? 'Pasan los dos de cada zona a octavos (el 1° gana la zona y el 2° la pierde). El 1° de una zona juega contra el 2° de la zona opuesta: A con E, B con F, C con G, D con H.'
      : 'Pasan los dos primeros de cada zona. Cruces de cuartos: A1 contra C2, B1 contra D2, C1 contra A2 y D1 contra B2.';
    sentences.push(
      `${option.zoneCount} zonas (${option.zoneSizes.join('-')} parejas). Cada pareja juega contra todas las de su zona.`,
      crossing,
    );
  } else {
    sentences.push(
      '4 zonas de 4. Cada pareja juega dos partidos de ronda 1 y dos de cruce.',
      'Pasan dos por zona a octavos.',
    );
  }
  const perPair = option.matchesPerPairMin === option.matchesPerPairMax
    ? `${option.matchesPerPairMin}`
    : `entre ${option.matchesPerPairMin} y ${option.matchesPerPairMax}`;
  sentences.push(`Partidos de zona por pareja: ${perPair}.`);
  sentences.push(`Total: ${option.totalMatches} partidos.`);
  return sentences;
};

const finish = (option) => {
  const minDays = option.phases.reduce((sum, phase) => sum + phase.minDays, 0);
  const maxDays = option.phases.reduce((sum, phase) => sum + phase.maxDays, 0);
  const totalMatches = option.phases.reduce((sum, phase) => sum + phase.matches, 0);
  const done = { ...option, minDays, maxDays, totalMatches };
  return { ...done, explanation: explain(done) };
};

// Strength spread of the zones when teams are dealt in serpentine order by strength.
const spreadFor = (option, strengths) => {
  if (!Array.isArray(strengths) || strengths.length !== option.teams || option.format === 'direct') return null;
  const ordered = [...strengths].sort((a, b) => b - a);
  const groups = serpentineGroups(ordered.map((value, index) => index), option.zoneSizes);
  const sums = groups.map((group) => group.reduce((sum, index) => sum + ordered[index], 0));
  return Math.max(...sums) - Math.min(...sums);
};

// Options for `teams` pairs in a tournament of `days` days.
// strengths (optional): one number per pair, e.g. circuit points or seed strength.
const planFormats = ({ teams, days, courts, dayMinutes, matchMinutes, strengths }) => {
  const slots = slotsPerDay({ courts, dayMinutes, matchMinutes });
  const candidates = [
    buildOption({ teams, format: 'direct', slots }),
    buildOption({ teams, zoneCount: 4, format: 'round_robin', slots }),
    buildOption({ teams, zoneCount: 8, format: 'round_robin', slots }),
    buildOption({ teams, zoneCount: 4, format: 'rounds', slots }),
  ]
    .filter(Boolean)
    .map(finish)
    .map((option) => ({
      ...option,
      zoneSpread: spreadFor(option, strengths),
      fitsDays: days >= option.minDays && days <= option.maxDays,
    }));

  const fitting = candidates
    .filter((option) => option.fitsDays)
    .sort((a, b) => {
      const spreadA = a.zoneSpread ?? 0;
      const spreadB = b.zoneSpread ?? 0;
      return spreadA - spreadB || b.matchesPerPairMin - a.matchesPerPairMin || a.totalMatches - b.totalMatches;
    });

  return {
    slotsPerDay: slots,
    days,
    options: candidates,
    recommended: fitting[0] ?? null,
    reason: fitting.length === 0
      ? 'Ninguna opción cierra en exactamente esa cantidad de días. Revisá días, canchas o duración del partido.'
      : null,
  };
};

module.exports = {
  planFormats,
  slotsPerDay,
  bracketPhases,
};
