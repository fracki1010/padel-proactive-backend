'use strict';

// Pure ranking for one tournament category. Stats are derived from played
// matches on every read, so a corrected result can never leave totals stale.
// Points: 3 per won match, 0 per lost match. Ties share a rank (1, 1, 3).

const WIN_POINTS = 3;

const emptyStats = () => ({ played: 0, won: 0, lost: 0, points: 0, opponents: {} });

const bump = (stats, opponentKey, won) => {
  stats.played += 1;
  if (won) {
    stats.won += 1;
    stats.points += WIN_POINTS;
  } else {
    stats.lost += 1;
  }
  const record = stats.opponents[opponentKey] || { won: 0, lost: 0 };
  if (won) record.won += 1;
  else record.lost += 1;
  stats.opponents[opponentKey] = record;
};

const sortRows = (rows) =>
  rows.sort(
    (a, b) =>
      b.points - a.points ||
      b.won - a.won ||
      String(a.name).localeCompare(String(b.name), 'es'),
  );

const withRank = (rows) => {
  let previous = null;
  let rank = 0;
  return rows.map((row, index) => {
    const key = `${row.points}:${row.won}`;
    if (key !== previous) {
      rank = index + 1;
      previous = key;
    }
    return { ...row, rank };
  });
};

const computeCategoryRanking = ({ teams = [], matches = [] }) => {
  const teamById = new Map(teams.map((team) => [String(team._id), team]));
  const pairStats = new Map();
  const playerStats = new Map();

  const pairOf = (id) => {
    if (!pairStats.has(id)) pairStats.set(id, emptyStats());
    return pairStats.get(id);
  };
  const playerOf = (userId, name) => {
    if (!playerStats.has(userId)) playerStats.set(userId, { ...emptyStats(), name });
    return playerStats.get(userId);
  };

  for (const match of matches) {
    if (match.status !== 'played' || !match.winner || !match.teamA || !match.teamB) continue;

    const sides = [
      { id: String(match.teamA), opponent: String(match.teamB) },
      { id: String(match.teamB), opponent: String(match.teamA) },
    ];
    for (const side of sides) {
      const won = String(match.winner) === side.id;
      bump(pairOf(side.id), side.opponent, won);

      const team = teamById.get(side.id);
      const opponentTeam = teamById.get(side.opponent);
      if (!team || !opponentTeam) continue;

      const rivalIds = [opponentTeam.player1UserId, opponentTeam.player2UserId].filter(Boolean).map(String);
      const ownPlayers = [
        { userId: team.player1UserId, name: team.player1Name },
        { userId: team.player2UserId, name: team.player2Name },
      ];
      for (const player of ownPlayers) {
        if (!player.userId) continue;
        const stats = playerOf(String(player.userId), player.name || 'Sin nombre');
        // A player counts for the match even when the rival pair has no linked client;
        // only linked rivals are recorded as head-to-head opponents.
        stats.played += 1;
        if (won) stats.won += 1;
        else stats.lost += 1;
        if (won) stats.points += WIN_POINTS;
        for (const rival of rivalIds) {
          const record = stats.opponents[rival] || { won: 0, lost: 0 };
          if (won) record.won += 1;
          else record.lost += 1;
          stats.opponents[rival] = record;
        }
      }
    }
  }

  const pairs = withRank(
    sortRows(
      [...pairStats.entries()].map(([id, stats]) => ({
        teamId: id,
        name: teamById.get(id)?.name ?? '',
        ...stats,
      })),
    ),
  );

  const players = withRank(
    sortRows(
      [...playerStats.entries()].map(([userId, stats]) => ({
        userId,
        ...stats,
      })),
    ),
  );

  return { pairs, players };
};

module.exports = { computeCategoryRanking, WIN_POINTS };
