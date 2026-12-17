const mongoose = require("mongoose");

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const isValidDate = (value) => ISO_DATE_REGEX.test(value);

const tournamentSchema = new mongoose.Schema(
  {
    companyId: { type: mongoose.Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "", trim: true },
    // Date-only YYYY-MM-DD strings: inclusive comparison keeps zone drift out.
    startDate: {
      type: String,
      required: true,
      trim: true,
      validate: { validator: isValidDate, message: "startDate debe usar el formato YYYY-MM-DD." },
    },
    endDate: {
      type: String,
      required: true,
      trim: true,
      validate: [
        { validator: isValidDate, message: "endDate debe usar el formato YYYY-MM-DD." },
        {
          validator(value) {
            return !this.startDate || value >= this.startDate;
          },
          message: "endDate debe ser igual o posterior a startDate.",
        },
      ],
    },
    status: {
      type: String,
      enum: ["draft", "in_progress", "finished", "cancelled"],
      default: "draft",
    },
    courts: [{ type: mongoose.Schema.Types.ObjectId, ref: "Court" }],
    // Zone format chosen by the admin: how many zones the teams are split into.
    // null = no zone phase (single-elimination only).
    zoneCount: { type: Number, default: null, min: 1, max: 26 },
    // round_robin: zones of three, every pair meets once. rounds: zones of four,
    // two rounds plus two crossing matches. Existing tournaments keep round_robin.
    zoneFormat: { type: String, enum: ["round_robin", "rounds"], default: "round_robin" },
    // Length of one proposed match, in minutes.
    matchDurationMinutes: { type: Number, default: 90, min: 30, max: 240 },
    // Circuit points per result; the admin edits it per tournament. Defaults in tournamentCircuit.js.
    pointsScale: {
      zoneWin: { type: Number, default: 3, min: 0 },
      earlyExit: { type: Number, default: 10, min: 0 },
      quarterfinal: { type: Number, default: 20, min: 0 },
      semifinal: { type: Number, default: 40, min: 0 },
      finalist: { type: Number, default: 60, min: 0 },
      champion: { type: Number, default: 100, min: 0 },
      _id: false,
    },
    // Venue printed on the planilla header; set by the admin per tournament.
    venue: { type: String, trim: true, maxlength: 120, default: '' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "Admin", default: null },
    activatedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

tournamentSchema.index({ companyId: 1, status: 1, startDate: 1, endDate: 1 });
tournamentSchema.index({ companyId: 1, createdAt: -1 });

module.exports = mongoose.model("Tournament", tournamentSchema);
