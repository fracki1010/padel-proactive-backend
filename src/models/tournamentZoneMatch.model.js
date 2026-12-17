const mongoose = require("mongoose");

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK_REGEX = /^\d{2}:\d{2}$/;

// One round-robin match inside a zone. Kept apart from TournamentMatch so the
// zone phase never collides with the (category, round, position) bracket index.
const tournamentZoneMatchSchema = new mongoose.Schema(
  {
    companyId: { type: mongoose.Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    tournament: { type: mongoose.Schema.Types.ObjectId, ref: "Tournament", required: true },
    category: { type: mongoose.Schema.Types.ObjectId, ref: "TournamentCategory", required: true },
    zone: { type: String, required: true, trim: true, uppercase: true },
    // Rounds format: 1 for the zone's first two matches, 2 for the crossings.
    // Round-robin matches are always round 1.
    round: { type: Number, default: 1, min: 1, max: 2 },
    teamA: { type: mongoose.Schema.Types.ObjectId, ref: "TournamentTeam", required: true },
    teamB: { type: mongoose.Schema.Types.ObjectId, ref: "TournamentTeam", required: true },
    // Sets won by each side, and optional game totals for the game-difference tie-break.
    setsA: { type: Number, default: null, min: 0 },
    setsB: { type: Number, default: null, min: 0 },
    gamesA: { type: Number, default: null, min: 0 },
    gamesB: { type: Number, default: null, min: 0 },
    // Set-by-set detail; empty for matches recorded with totals only.
    sets: { type: [{ _id: false, a: Number, b: Number, superTiebreak: Boolean }], default: [] },
    // Planilla number inside the category: zones first, then the bracket continues.
    number: { type: Number, default: null, min: 1 },
    winner: { type: mongoose.Schema.Types.ObjectId, ref: "TournamentTeam", default: null },
    status: { type: String, enum: ["pending", "played"], default: "pending" },
    scheduleStatus: {
      type: String,
      enum: ["unscheduled", "proposed", "confirmed", "pending"],
      default: "unscheduled",
    },
    date: {
      type: String,
      default: null,
      validate: { validator: (value) => value === null || ISO_DATE_REGEX.test(value), message: "date debe usar el formato YYYY-MM-DD." },
    },
    startTime: {
      type: String,
      default: null,
      validate: { validator: (value) => value === null || CLOCK_REGEX.test(value), message: "startTime debe usar HH:MM." },
    },
    endTime: {
      type: String,
      default: null,
      validate: { validator: (value) => value === null || CLOCK_REGEX.test(value), message: "endTime debe usar HH:MM." },
    },
    court: { type: mongoose.Schema.Types.ObjectId, ref: "Court", default: null },
  },
  { timestamps: true },
);

tournamentZoneMatchSchema.index({ category: 1, zone: 1 });
tournamentZoneMatchSchema.index({ companyId: 1, tournament: 1 });
tournamentZoneMatchSchema.index({ companyId: 1, court: 1, date: 1 });

module.exports = mongoose.model("TournamentZoneMatch", tournamentZoneMatchSchema);
