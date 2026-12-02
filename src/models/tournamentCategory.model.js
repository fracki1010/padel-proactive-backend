const mongoose = require("mongoose");

const tournamentCategorySchema = new mongoose.Schema(
  {
    companyId: { type: mongoose.Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    tournament: { type: mongoose.Schema.Types.ObjectId, ref: "Tournament", required: true },
    name: { type: String, required: true, trim: true },
    maxTeams: {
      type: Number,
      default: null,
      min: 2,
      max: 64,
      validate: {
        validator: (value) => value === null || Number.isInteger(value),
        message: "maxTeams debe ser un entero.",
      },
    },
    seeding: { type: String, enum: ["manual", "shuffle"], default: "shuffle" },
    // Display order inside the tournament (lower first).
    order: {
      type: Number,
      default: 0,
      validate: {
        validator: (value) => Number.isInteger(value),
        message: "order debe ser un entero.",
      },
    },
    // Filled by the bracket engine when the category is generated.
    bracketSize: { type: Number, default: null },
    // Set when the registered team set changes after generation; results and
    // scheduling stay blocked until the bracket is regenerated.
    bracketStale: { type: Boolean, default: false },
    status: { type: String, enum: ["draft", "active", "completed"], default: "draft" },
    // Manual draw per zone: the admin's order for teams that tie on every criterion.
    // Keys are zone letters, values are team ids in order.
    zoneDraws: { type: Map, of: [String], default: undefined },
  },
  { timestamps: true },
);

tournamentCategorySchema.index({ tournament: 1, name: 1 }, { unique: true });
tournamentCategorySchema.index({ companyId: 1, tournament: 1 });

module.exports = mongoose.model("TournamentCategory", tournamentCategorySchema);
