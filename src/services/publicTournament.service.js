'use strict';

// Read-only tournament views for the public club page. They expose names,
// results and schedules only: never phones, emails or account data.

const Tournament = require('../models/tournament.model');
const TournamentCategory = require('../models/tournamentCategory.model');
const TournamentTeam = require('../models/tournamentTeam.model');
const TournamentMatch = require('../models/tournamentMatch.model');
const TournamentZoneMatch = require('../models/tournamentZoneMatch.model');
const Court = require('../models/court.model');
const TimeSlot = require('../models/timeSlot.model');
const { computeCategoryRanking } = require('./tournamentRanking');
const { categoryLevel } = require('./tournamentCategoryLevel');
const { toBracketResponse } = require('./tournament.service');

const PUBLIC_STATUSES = ['in_progress', 'finished'];

const publicTeam = (team) => ({
  _id: team._id,
  name: team.name,
  player1Name: team.player1Name,
  player2Name: team.player2Name,
  seed: team.seed ?? null,
  status: team.status,
});

const listPublicTournaments = async ({ companyId }) => {
  const tournaments = await Tournament.find({ companyId, status: { $in: PUBLIC_STATUSES } })
    .sort({ startDate: -1 });
  const courtIds = [...new Set(tournaments.flatMap((item) => item.courts.map(String)))];
  const courts = await Court.find({ companyId, _id: { $in: courtIds } });
  const courtName = new Map(courts.map((court) => [String(court._id), court.name]));
  return tournaments.map((item) => ({
    _id: item._id,
    name: item.name,
    description: item.description || '',
    startDate: item.startDate,
    endDate: item.endDate,
    status: item.status,
    courts: item.courts.map((id) => courtName.get(String(id)) || 'Cancha'),
  }));
};

const getPublicTournament = async ({ companyId, id }) => {
  const tournament = await Tournament.findOne({ _id: id, companyId, status: { $in: PUBLIC_STATUSES } });
  if (!tournament) return { ok: false, status: 404, error: 'Torneo no encontrado' };

  const [categories, teams, matches, zoneMatches, courts] = await Promise.all([
    TournamentCategory.find({ companyId, tournament: id }).sort({ order: 1, name: 1 }),
    TournamentTeam.find({ companyId, tournament: id, status: 'registered' }),
    TournamentMatch.find({ companyId, tournament: id }).sort({ round: 1, position: 1 }),
    TournamentZoneMatch.find({ companyId, tournament: id, scheduleStatus: 'confirmed' }).sort({ zone: 1, _id: 1 }),
    Court.find({ companyId, _id: { $in: tournament.courts } }),
  ]);

  const timeSlotIds = [...new Set(matches.filter((m) => m.timeSlot).map((m) => String(m.timeSlot)))];
  const slots = await TimeSlot.find({ companyId, _id: { $in: timeSlotIds } });
  const teamById = new Map(teams.map((team) => [String(team._id), team]));
  const courtById = new Map(courts.map((court) => [String(court._id), court.name]));
  const slotById = new Map(slots.map((slot) => [String(slot._id), slot]));
  const categoryById = new Map(categories.map((category) => [String(category._id), category]));
  const teamName = (id) => (id ? teamById.get(String(id))?.name || 'Por definir' : 'Por definir');

  const publicCategories = categories.map((category) => {
    const categoryMatches = matches.filter((m) => String(m.category) === String(category._id));
    return {
      _id: category._id,
      name: category.name,
      status: category.status,
      teams: teams.filter((team) => String(team.category) === String(category._id)).map(publicTeam),
      bracket: toBracketResponse(categoryMatches, category.bracketSize || null),
    };
  });

  // Phase label for a playoff round: the last three rounds of a bracket are
  // quarterfinal, semifinal and final, whatever the bracket size.
  const playoffPhase = (round, bracketSize) => {
    const total = Math.log2(bracketSize || 1);
    if (round === total) return 'Final';
    if (round === total - 1) return 'Semifinal';
    if (round === total - 2) return 'Cuartos de final';
    return `Ronda ${round}`;
  };

  // Only matches with a date, a court and a time reach the public schedule:
  // legacy bracket matches scheduled from a time slot, and confirmed proposals.
  const playoffSchedule = matches
    .filter((m) => m.date && m.court && (m.timeSlot || m.scheduleStatus === 'confirmed'))
    .map((m) => {
      const slot = slotById.get(String(m.timeSlot));
      const bracketSize = categoryById.get(String(m.category))?.bracketSize;
      return {
        _id: m._id,
        phase: playoffPhase(m.round, bracketSize),
        date: m.date,
        startTime: slot?.startTime || m.startTime || '',
        endTime: slot?.endTime || m.endTime || '',
        court: courtById.get(String(m.court)) || 'Cancha',
        category: categoryById.get(String(m.category))?.name || '',
        round: m.round,
        teamA: teamName(m.teamA),
        teamB: teamName(m.teamB),
        status: m.status,
        scoreA: m.scoreA ?? null,
        scoreB: m.scoreB ?? null,
        winner: m.winner ? String(m.winner) : null,
        teamAId: m.teamA ? String(m.teamA) : null,
        teamBId: m.teamB ? String(m.teamB) : null,
      };
    });

  const zoneSchedule = zoneMatches.map((m) => ({
    _id: m._id,
    phase: `Zona ${m.zone}`,
    date: m.date,
    startTime: m.startTime || '',
    endTime: m.endTime || '',
    court: courtById.get(String(m.court)) || 'Cancha',
    category: categoryById.get(String(m.category))?.name || '',
    round: null,
    teamA: teamName(m.teamA),
    teamB: teamName(m.teamB),
    status: m.status,
    scoreA: m.setsA ?? null,
    scoreB: m.setsB ?? null,
    winner: m.winner ? String(m.winner) : null,
    teamAId: m.teamA ? String(m.teamA) : null,
    teamBId: m.teamB ? String(m.teamB) : null,
  }));

  const schedule = [...zoneSchedule, ...playoffSchedule].sort((a, b) =>
    a.date === b.date ? a.startTime.localeCompare(b.startTime) : a.date.localeCompare(b.date),
  );

  return {
    ok: true,
    status: 200,
    data: {
      tournament: {
        _id: tournament._id,
        name: tournament.name,
        description: tournament.description || '',
        startDate: tournament.startDate,
        endDate: tournament.endDate,
        status: tournament.status,
        courts: tournament.courts.map((id) => courtById.get(String(id)) || 'Cancha'),
      },
      categories: publicCategories,
      schedule,
    },
  };
};

// Club-wide ranking across every played match of every tournament. Points
// accumulate: each win is worth 3 points wherever it was played.
const buildClubRanking = ({ teams, matches }) => {
  const { players } = computeCategoryRanking({ teams, matches });

  const teamById = new Map(teams.map((team) => [String(team._id), team]));
  const tournamentsByUser = new Map();
  for (const match of matches) {
    for (const teamId of [match.teamA, match.teamB]) {
      const team = teamById.get(String(teamId));
      if (!team) continue;
      for (const userId of [team.player1UserId, team.player2UserId].filter(Boolean).map(String)) {
        if (!tournamentsByUser.has(userId)) tournamentsByUser.set(userId, new Set());
        tournamentsByUser.get(userId).add(String(match.tournament));
      }
    }
  }

  const nameById = new Map(players.map((row) => [row.userId, row.name]));
  return players.map((row) => ({
      userId: row.userId,
      rank: row.rank,
      name: row.name,
      tournaments: tournamentsByUser.get(row.userId)?.size || 0,
      played: row.played,
      won: row.won,
      lost: row.lost,
      points: row.points,
      opponents: Object.entries(row.opponents).map(([opponentId, record]) => ({
        name: nameById.get(opponentId) || '',
        won: record.won,
        lost: record.lost,
      })),
  }));
};

// One ranking per category name, across the club's tournaments. Rows keep the
// same shape plus `category` and `level`, so higher levels come first.
const getClubRanking = async ({ companyId }) => {
  const [teams, matches, categories] = await Promise.all([
    TournamentTeam.find({ companyId }),
    TournamentMatch.find({ companyId, status: 'played' }),
    TournamentCategory.find({ companyId }).select('name').lean(),
  ]);
  const categoryById = new Map(categories.map((category) => [String(category._id), category.name.trim()]));
  const groups = new Map();
  const keyOfTeam = new Map();
  for (const team of teams) {
    const name = categoryById.get(String(team.category));
    if (!name) continue;
    const key = name.toLowerCase();
    if (!groups.has(key)) groups.set(key, { name, level: categoryLevel(name), teams: [], matches: [] });
    groups.get(key).teams.push(team);
    keyOfTeam.set(String(team._id), key);
  }
  for (const match of matches) {
    const group = groups.get(keyOfTeam.get(String(match.teamA)));
    if (group) group.matches.push(match);
  }
  const ordered = [...groups.values()].sort((a, b) => (a.level ?? 99) - (b.level ?? 99) || a.name.localeCompare(b.name));
  const data = ordered.flatMap((group) =>
    buildClubRanking({ teams: group.teams, matches: group.matches }).map((row) => ({ ...row, category: group.name, level: group.level })),
  );
  return { ok: true, status: 200, data };
};

module.exports = {
  listPublicTournaments,
  getPublicTournament,
  getClubRanking,
  buildClubRanking,
};
