'use strict';

// Set-by-set scoring for a best-of-three padel match. Each set is { a, b } games.
// A third set may be a super tiebreak played to 10 points: it decides the set but adds
// no games to the totals (default; the admin planilla counts sets for it).

const SUPER_TIEBREAK_POINTS = 10;

const fail = (error) => ({ ok: false, error });

const isGameCount = (value) => Number.isInteger(value) && value >= 0;

const validSetScore = (a, b, superTiebreak) => {
  const max = Math.max(a, b);
  const min = Math.min(a, b);
  if (superTiebreak) return max - min >= 2;
  return (max === 6 && min <= 4) || (max === 7 && (min === 5 || min === 6));
};

const resolveSets = (sets) => {
  if (!Array.isArray(sets) || sets.length < 2 || sets.length > 3) {
    return fail('Cargá 2 o 3 sets.');
  }
  let setsA = 0;
  let setsB = 0;
  let gamesA = 0;
  let gamesB = 0;
  const normalized = [];

  for (const [index, set] of sets.entries()) {
    const a = set?.a;
    const b = set?.b;
    if (!isGameCount(a) || !isGameCount(b)) return fail('Cada set necesita juegos enteros, sin negativos.');
    if (a === b) return fail('Un set no puede terminar empatado.');
    if (setsA === 2 || setsB === 2) return fail('El partido ya terminó; sobra un set.');

    const superTiebreak = index === 2 && Math.max(a, b) >= SUPER_TIEBREAK_POINTS;
    if (!validSetScore(a, b, superTiebreak)) {
      return fail(superTiebreak
        ? 'El súper tiebreak se gana por dos puntos.'
        : 'Set inválido: se juega a 6 (con dos de diferencia), 7-5 o 7-6.');
    }

    if (a > b) setsA += 1;
    else setsB += 1;
    if (!superTiebreak) {
      gamesA += a;
      gamesB += b;
    }
    normalized.push({ a, b, superTiebreak });
  }

  if (setsA !== 2 && setsB !== 2) return fail('El partido se gana al mejor de tres sets.');
  return { ok: true, setsA, setsB, gamesA, gamesB, winner: setsA > setsB ? 'A' : 'B', sets: normalized };
};

module.exports = { resolveSets, SUPER_TIEBREAK_POINTS };
