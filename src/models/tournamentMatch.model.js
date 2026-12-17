const mongoose = require("mongoose");

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const tournamentMatchSchema = new mongoose.Schema(
  {
    companyId: { type: mongoose.Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    tournament: { type: mongoose.Schema.Types.ObjectId, ref: "Tournament", required: true },
    category: { type: mongoose.Schema.Types.ObjectId, ref: "TournamentCategory", required: true },
    // The bracket tree is derived from (round, position); it is never persisted.
    // Round 1 is the first round; the final is log2(bracketSize).
    round: {
      type: Number,
      required: true,
      min: 1,
      validate: { validator: Number.isInteger, message: "round debe ser un entero." },
    },
    position: {
      type: Number,
      required: true,
      min: 0,
      validate: { validator: Number.isInteger, message: "position debe ser un entero." },
    },
    teamA: { type: mongoose.Schema.Types.ObjectId, ref: "TournamentTeam", default: null },
    teamB: { type: mongoose.Schema.Types.ObjectId, ref: "TournamentTeam", default: null },
    winner: { type: mongoose.Schema.Types.ObjectId, ref: "TournamentTeam", default: null },
    scoreA: { type: Number, default: null },
    scoreB: { type: Number, default: null },
    // Set-by-set detail; empty for matches recorded with set counts only.
    sets: { type: [{ _id: false, a: Number, b: Number, superTiebreak: Boolean }], default: [] },
    // Planilla number inside the category: zones first, then the bracket continues.
    number: { type: Number, default: null, min: 1 },
    status: { type: String, enum: ["pending", "ready", "played", "bye"], default: "pending" },
    court: { type: mongoose.Schema.Types.ObjectId, ref: "Court", default: null },
    date: {
      type: String,
      default: null,
      validate: {
        validator: (value) => value === null || ISO_DATE_REGEX.test(value),
        message: "date debe usar el formato YYYY-MM-DD.",
      },
    },
    timeSlot: { type: mongoose.Schema.Types.ObjectId, ref: "TimeSlot", default: null },
    // Playoff matches are the only ones stored here; zone matches live in TournamentZoneMatch.
    // Scheduling state is separate from the bracket status so a bracket never changes when times do.
    startTime: { type: String, default: null },
    endTime: { type: String, default: null },
    scheduleStatus: {
      type: String,
      enum: ["unscheduled", "proposed", "confirmed", "pending"],
      default: "unscheduled",
    },
  },
  { timestamps: true },
);

tournamentMatchSchema.index({ category: 1, round: 1, position: 1 }, { unique: true });
tournamentMatchSchema.index({ companyId: 1, tournament: 1 });
tournamentMatchSchema.index({ companyId: 1, court: 1, date: 1 });

module.exports = mongoose.model("TournamentMatch", tournamentMatchSchema);
