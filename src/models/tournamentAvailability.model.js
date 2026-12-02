const mongoose = require("mongoose");

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK_REGEX = /^\d{2}:\d{2}$/;

const rangeSchema = new mongoose.Schema(
  {
    date: { type: String, required: true, validate: { validator: (v) => ISO_DATE_REGEX.test(v), message: "date debe usar el formato YYYY-MM-DD." } },
    start: { type: String, required: true, validate: { validator: (v) => CLOCK_REGEX.test(v), message: "start debe usar HH:MM." } },
    end: { type: String, required: true, validate: { validator: (v) => CLOCK_REGEX.test(v), message: "end debe usar HH:MM." } },
  },
  { _id: false },
);

// Times one player does NOT work in one tournament. `player` is 1 or 2 (the
// player's slot in the pair). Ranges are the blocks as the player sent them; the
// free time is computed from the club day window when the proposal runs.
const tournamentAvailabilitySchema = new mongoose.Schema(
  {
    companyId: { type: mongoose.Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    tournament: { type: mongoose.Schema.Types.ObjectId, ref: "Tournament", required: true },
    team: { type: mongoose.Schema.Types.ObjectId, ref: "TournamentTeam", required: true },
    player: { type: Number, enum: [1, 2], required: true },
    ranges: { type: [rangeSchema], default: [] },
  },
  { timestamps: true },
);

tournamentAvailabilitySchema.index({ tournament: 1, team: 1, player: 1 }, { unique: true });

module.exports = mongoose.model("TournamentAvailability", tournamentAvailabilitySchema);
