// src/models/user.model.js
const mongoose = require("mongoose");

const userSchema = new mongoose.Schema(
  {
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Company",
      default: null,
    },
    whatsappId: {
      type: String,
      // Opcional: un cliente cargado a mano puede no estar en WhatsApp todavía.
      required: false,
      trim: true, // El ID de WhatsApp (ej: 5491122334455@c.us)
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    phoneNumber: {
      type: String,
      required: true,
    },
    // Alternate WhatsApp identities for a verified user (e.g. a Linked-Device
    // id like "38552364683267@lid"). Links the raw chatId to the real account
    // without overwriting `whatsappId`.
    whatsappAliases: {
      type: [String],
      default: [],
    },
    level: {
      type: String,
      enum: ["principiante", "intermedio", "avanzado", "pro"],
      default: "intermedio",
    },
    fixedTurns: [
      {
        court: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Court",
          required: true,
        },
        dayOfWeek: {
          type: Number, // 0-6 (Sunday-Saturday)
          required: true,
        },
        timeSlot: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "TimeSlot",
          required: true,
        },
      },
    ],
    lastInteraction: {
      type: Date,
      default: Date.now,
    },
    penalties: {
      type: Number,
      default: 0,
    },
    isSuspended: {
      type: Boolean,
      default: false,
    },
    attendanceConfirmedCount: {
      type: Number,
      default: 0,
    },
    accountOrigin: {
      type: String,
      enum: ["whatsapp", "sistema", "google"],
      default: "sistema",
    },
    // Personal data captured at client creation. All optional so existing clients stay valid.
    email: {
      type: String,
      trim: true,
      lowercase: true,
      default: "",
    },
    birthDate: {
      type: Date,
      default: null,
    },
    gender: {
      type: String,
      enum: ["femenino", "masculino", "otro", ""],
      default: "",
    },
    // Tournament totals. Updated when a tournament match is closed; the rank
    // position is computed at query time from rankingPoints, never stored.
    tournamentStats: {
      matchesPlayed: { type: Number, default: 0, min: 0 },
      matchesWon: { type: Number, default: 0, min: 0 },
      matchesLost: { type: Number, default: 0, min: 0 },
      rankingPoints: { type: Number, default: 0, min: 0 },
    },
  },
  {
    timestamps: true,
  },
);

// Parcial: solo los usuarios CON whatsappId compiten por unicidad. Sin el filtro,
// dos clientes sin WhatsApp (null) chocaban y el alta fallaba.
userSchema.index(
  { companyId: 1, whatsappId: 1 },
  { unique: true, partialFilterExpression: { whatsappId: { $type: "string" } } },
);
// Unique partial index on phoneNumber: prevents duplicate clients per company,
// but allows multiple users with empty/null phone (e.g. system accounts without phone).
userSchema.index(
  { companyId: 1, phoneNumber: 1 },
  {
    unique: true,
    partialFilterExpression: { phoneNumber: { $exists: true, $ne: "" } },
  },
);

// An alias may bind to at most one user per company. MUST be partial: documents
// with an empty/missing `whatsappAliases` array are indexed as null, so a plain
// unique index would allow only ONE user without aliases per company (E11000).
userSchema.index(
  { companyId: 1, whatsappAliases: 1 },
  {
    unique: true,
    partialFilterExpression: { "whatsappAliases.0": { $exists: true } },
  },
);

module.exports = mongoose.model("User", userSchema);
