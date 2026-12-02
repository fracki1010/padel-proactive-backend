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

// Free time that one pair entered for one tournament. Ranges are stored as the
// pair sent them; merging happens when the proposal is computed.
const tournamentAvailabilitySchema = new mongoose.Schema(
  {
    companyId: { type: mongoose.Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    tournament: { type: mongoose.Schema.Types.ObjectId, ref: "Tournament", required: true },
    team: { type: mongoose.Schema.Types.ObjectId, ref: "TournamentTeam", required: true },
    ranges: { type: [rangeSchema], default: [] },
  },
  { timestamps: true },
);

tournamentAvailabilitySchema.index({ tournament: 1, team: 1 }, { unique: true });

module.exports = mongoose.model("TournamentAvailability", tournamentAvailabilitySchema);
