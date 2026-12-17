'use strict';

// Circuit points: pure functions, no database. A pair earns points in each tournament
// from its zone wins and from the stage it reached in the bracket. The scale is stored
// per tournament and editable by the admin; these are the defaults.

const DEFAULT_POINTS_SCALE = Object.freeze({
  zoneWin: 3,
  earlyExit: 10,
  quarterfinal: 20,
  semifinal: 40,
  finalist: 60,
  champion: 100,
});

const SCALE_KEYS = Object.keys(DEFAULT_POINTS_SCALE);

const normalizeName = (value = '') =>
  String(value).trim().toLowerCase().replace(/\s+/g, ' ');

// A player is their account when they have one; otherwise name plus phone.
const playerKey = (userId, name, phone) => {
  if (userId) return `user:${String(userId)}`;
  return `guest:${normalizeName(name)}|${String(phone || '').replace(/\D/g, '')}`;
};

// A pair is the sorted pair of its players, so the same two people match across tournaments.
const pairKey = (team) => {
  const keys = [
    playerKey(team.player1UserId, team.player1Name, team.player1Phone),
    playerKey(team.player2UserId, team.player2Name, team.player2Phone),
  ];
  return keys.sort().join('+');
};

const withScale = (scale = {}) => {
  const merged = { ...DEFAULT_POINTS_SCALE };
  for (const key of SCALE_KEYS) {
    if (Number.isFinite(scale[key]) && scale[key] >= 0) merged[key] = scale[key];
  }
  return merged;
};

// Points per team in one category. Zone wins count per match; the bracket counts the
// furthest stage a team reached (the champion gets the champion points).
const categoryPoints = ({ teams = [], zoneMatches = [], bracketMatches = [], bracketSize = null, scale }) => {
  const points = withScale(scale);
  const byTeam = new Map(teams.map((team) => [String(team._id), 0]));
  const add = (id, value) => {
    if (byTeam.has(id)) byTeam.set(id, byTeam.get(id) + value);
  };

  for (const match of zoneMatches) {
    if (match.status !== 'played' || !match.winner) continue;
    add(String(match.winner), points.zoneWin);
  }

  const total = bracketSize && bracketSize > 1 ? Math.log2(bracketSize) : 0;
  for (const match of bracketMatches) {
    if (match.status !== 'played' || !match.winner || !total) continue;
    const winner = String(match.winner);
    const loser = String(match.teamA) === winner ? match.teamB : match.teamA;
    if (!loser) continue;
    if (match.round === total) {
      add(winner, points.champion);
      add(String(loser), points.finalist);
    } else if (match.round === total - 1) {
      add(String(loser), points.semifinal);
    } else if (match.round === total - 2) {
      add(String(loser), points.quarterfinal);
    } else {
      add(String(loser), points.earlyExit);
    }
  }
  return byTeam;
};

// Sums pair points across tournaments. `entries`: [{ key, name, points }].
const aggregateRanking = (entries) => {
  const totals = new Map();
  for (const entry of entries) {
    const current = totals.get(entry.key) || { key: entry.key, name: entry.name, points: 0, tournaments: 0 };
    current.points += entry.points;
    current.tournaments += 1;
    totals.set(entry.key, current);
  }
  const rows = [...totals.values()].sort(
    (a, b) => b.points - a.points || String(a.name).localeCompare(String(b.name), 'es'),
  );
  let rank = 0;
  let previous = null;
  return rows.map((row, index) => {
    if (row.points !== previous) {
      rank = index + 1;
      previous = row.points;
    }
    return { ...row, rank };
  });
};

// Proposed seeds: highest circuit points first; pairs with no points keep name order.
const proposeSeeds = (teams, rankingByKey) =>
  teams
    .map((team) => ({
      teamId: String(team._id),
      name: team.name,
      key: pairKey(team),
      points: rankingByKey.get(pairKey(team))?.points ?? 0,
    }))
    .sort((a, b) => b.points - a.points || String(a.name).localeCompare(String(b.name), 'es'))
    .map((row, index) => ({ ...row, proposedSeed: index + 1 }));

module.exports = {
  DEFAULT_POINTS_SCALE,
  SCALE_KEYS,
  playerKey,
  pairKey,
  withScale,
  categoryPoints,
  aggregateRanking,
  proposeSeeds,
};
