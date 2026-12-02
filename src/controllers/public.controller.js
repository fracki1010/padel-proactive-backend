const jwt = require("jsonwebtoken");
const axios = require("axios");
const mongoose = require("mongoose");
const Company = require("../models/company.model");
const Court = require("../models/court.model");
const TimeSlot = require("../models/timeSlot.model");
const Booking = require("../models/booking.model");
const Announcement = require("../models/announcement.model");
const ClientAccount = require("../models/clientAccount.model");
const OtpVerification = require("../models/otpVerification.model");
const User = require("../models/user.model");
const FixedBooking = require("../models/fixedBooking.model");
const {
  SLOT_LOCK_TTL_MS,
  acquireSlotLock,
  releaseSlotLock,
  applyLocksToAvailability,
  createMongooseSlotLockStore,
} = require("../services/slotLock.service");
const {
  materializeFixedBookingsForDate,
} = require("../services/fixedTurnsMaterialization.service");
const {
  findConflictingFixedForBooking,
  getWeekdayFromDate,
} = require("../services/fixedBooking.service");
const { getCancellationContactPhone } = require("../services/bookingService");
const { isMongoConnected } = require("../config/database");
const { formatBookingDateShort } = require("../utils/formatBookingDateShort");
const { toIsoDateString } = require("../utils/isoDate");
const {
  COMMAND_TYPES,
  enqueueWhatsappCommand,
} = require("../services/whatsappCommandQueue.service");
const {
  sendBookingWhatsappConfirmation,
} = require("../services/bookingWhatsappConfirmation.service");
const { getWhatsappIdByPhone } = require("../utils/getWhatsappIdByPhone");
const {
  getCancellationLockHours,
  getDepositSettings,
  isPhoneExempt,
  getBookingsPaused,
} = require("../services/appConfig.service");
const {
  buildActiveAnnouncementsQuery,
} = require("../services/announcement.service");
const {
  buildNormalizedPhone,
  phoneMatchQuery,
  planGoogleAuth,
  verifyOtpCode,
  resolveClientByVerifiedPhone,
  completeRegistration: createClientRegistration,
} = require("../services/clientAuth.service");
const {
  getActiveCredential,
} = require("../services/paymentCredential.service");
const {
  createDepositPreference,
} = require("../services/mercadopago.service");
const {
  buildDepositFields,
  buildDepositPaymentLink,
  markRefundableOnCancel,
} = require("../services/deposit.service");
const {
  notifyDepositPending,
} = require("../services/depositNotification.service");
const {
  getWhatsappRuntimeState,
} = require("../services/whatsappRuntimeState.service");
const { CryptoConfigError } = require("../lib/crypto");
const {
  groupSlotsByCourt,
  collectEffectiveSlots,
  buildAvailabilityPairs,
} = require("../utils/slotSchedule");
const {
  canResolveTournamentBlocks,
  getBlockedCourtsForDate,
  isCourtBlockedByTournament,
} = require("../services/tournamentBlocking.service");
const {
  canResolveClosures,
  isClubClosedForDate,
} = require("../services/clubClosure.service");

const CLOSURE_UNAVAILABLE_ERROR =
  "No podemos verificar la disponibilidad por un problema técnico. Intentá nuevamente en unos minutos.";

const JWT_SECRET = process.env.JWT_SECRET;
// Duración de la sesión del cliente del portal (default: 1 año).
const JWT_CLIENT_EXPIRES_IN = process.env.JWT_CLIENT_EXPIRES_IN || "365d";

const TIMEZONE = "America/Argentina/Buenos_Aires";

// Devuelve la medianoche UTC del día actual en la timezone dada
const todayUtcMidnightInTimezone = (timeZone) => {
  const localDate = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const [y, m, d] = localDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};

const getMinutesUntilSlotStart = (dateStr, timeStr) => {
  const [year, month, day] = String(dateStr).split("-").map(Number);
  const [hour, minute] = String(timeStr).split(":").map(Number);

  const nowInTz = new Intl.DateTimeFormat("en-GB", {
    timeZone: TIMEZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date());
  const nowH = Number(nowInTz.find((p) => p.type === "hour")?.value || 0);
  const nowM = Number(nowInTz.find((p) => p.type === "minute")?.value || 0);
  const nowMinutes = nowH * 60 + nowM;

  const todayInTz = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
  const [ty, tm, td] = todayInTz.split("-").map(Number);
  const todayUtc = Date.UTC(ty, tm - 1, td);
  const targetUtc = Date.UTC(year, month - 1, day);
  const daysDiff = (targetUtc - todayUtc) / (24 * 60 * 60 * 1000);

  return daysDiff * 24 * 60 + hour * 60 + minute - nowMinutes;
};
const OTP_TTL_MINUTES = 10;

// ─── Helpers ────────────────────────────────────────────────────────────────

const parseDateToUtcMidnight = (value) => {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  parsed.setUTCHours(0, 0, 0, 0);
  return parsed;
};

const resolveCompany = async (slug) => {
  if (!slug) return null;
  return Company.findOne({ slug: slug.toLowerCase(), isActive: true });
};

// Best-effort read of the club's WhatsApp bot phone from its runtime state.
// This is the club admin contact used when a client cannot self-cancel. A read
// failure must never break the endpoint: fall back to an empty contact.
const resolveClubContactPhone = async (companyId) => {
  try {
    const state = await getWhatsappRuntimeState(companyId);
    return state?.phone || "";
  } catch {
    return "";
  }
};

const signClientToken = (client, companyId) =>
  jwt.sign(
    { id: client._id, email: client.email, companyId, type: "client" },
    JWT_SECRET,
    { expiresIn: JWT_CLIENT_EXPIRES_IN },
  );

const clientPayload = (client) => ({
  id: client._id,
  name: client.name,
  email: client.email,
  phone: client.phone,
});

const maskPhone = (digits = "") => {
  if (digits.length < 4) return "****";
  return `${"*".repeat(digits.length - 4)}${digits.slice(-4)}`;
};

const generateOtp = () =>
  String(Math.floor(100000 + Math.random() * 900000));

const verifyFirebaseIdToken = async (idToken) => {
  const apiKey = process.env.FIREBASE_API_KEY;
  if (!apiKey) throw new Error("FIREBASE_API_KEY no configurado en el backend");
  const { data } = await axios.post(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${apiKey}`,
    { idToken },
  );
  const user = data?.users?.[0];
  if (!user) throw new Error("Token de Google inválido");
  return { email: user.email, name: user.displayName || "", photo: user.photoUrl || "" };
};

// ─── Endpoints públicos ──────────────────────────────────────────────────────

// GET /api/public/:slug
const getClubInfo = async (req, res) => {
  try {
    const company = await resolveCompany(req.params.slug);
    if (!company) {
      return res.status(404).json({ success: false, error: "Club no encontrado" });
    }

    // Resilient: never block the portal on a DB hiccup (mongoose buffers
    // queries while disconnected, which would hang the request).
    const depositSettingsForPortal = await getDepositSettings(company._id).catch(() => null);
    const adminPhone = isMongoConnected()
      ? await getCancellationContactPhone(company._id).catch(() => "")
      : "";
    const [courts, slots, cancellationLockHours, contactPhone, bookingsPaused] = await Promise.all([
      Court.find({ companyId: company._id, isActive: true }).sort({ name: 1 }),
      TimeSlot.find({ companyId: company._id, isActive: true }).sort({ order: 1, startTime: 1 }),
      getCancellationLockHours(company._id),
      resolveClubContactPhone(company._id),
      getBookingsPaused(company._id),
    ]);

    return res.json({
      success: true,
      data: {
        club: { name: company.name, address: company.address, coverImage: company.coverImage || "", companyId: company._id.toString(), contactPhone, adminPhone: String(adminPhone || "").replace(/\D/g, ""), bookingsPaused,
          deposit: {
            enabled: Boolean(depositSettingsForPortal?.depositEnabled),
            amount: Number(depositSettingsForPortal?.depositAmount) || 0,
            method: depositSettingsForPortal?.depositMethod === "mercadopago" ? "mercadopago" : "transfer",
            alias: depositSettingsForPortal?.depositAlias || "",
            cbu: depositSettingsForPortal?.depositCbu || "",
            holder: depositSettingsForPortal?.depositHolder || "",
            holdMinutes: Number(depositSettingsForPortal?.holdMinutes) || 0,
          } },
        courts,
        slots,
        cancellationLockHours,
      },
    });
  } catch (err) {
    console.error("[public.controller]", err);
    return res.status(500).json({ success: false, error: "Error interno" });
  }
};

// GET /api/public/:slug/availability?date=YYYY-MM-DD
const getAvailability = async (req, res) => {
  try {
    const company = await resolveCompany(req.params.slug);
    if (!company) {
      return res.status(404).json({ success: false, error: "Club no encontrado" });
    }

    const { date } = req.query;
    if (!date) {
      return res.status(400).json({ success: false, error: "Parámetro 'date' requerido" });
    }

    const searchDate = parseDateToUtcMidnight(date);
    if (!searchDate) {
      return res.status(400).json({ success: false, error: "Fecha inválida" });
    }

    // Availability materializes fixed turns, so it must not run while the
    // closure state is unknown. Never claim the club is open in that case.
    if (!canResolveClosures()) {
      return res.status(503).json({
        success: false,
        error: CLOSURE_UNAVAILABLE_ERROR,
      });
    }

    const closure = await isClubClosedForDate(company._id, searchDate);
    if (closure.closed) {
      return res.json({
        success: true,
        data: {
          closed: true,
          closureReason: closure.reason,
          courts: [],
          slots: [],
          availability: [],
        },
      });
    }

    await materializeFixedBookingsForDate({ companyId: company._id, searchDate });

    const holderId = req.query.holderId ? String(req.query.holderId) : null;
    const now = new Date();
    const lockStore = createMongooseSlotLockStore();

    const [courts, slots, bookings, activeLocks] = await Promise.all([
      Court.find({ companyId: company._id, isActive: true }).sort({ name: 1 }),
      TimeSlot.find({ companyId: company._id, isActive: true }).sort({ order: 1, startTime: 1 }),
      Booking.find({
        companyId: company._id,
        date: searchDate,
        status: { $nin: ["cancelado"] },
      }).select("court timeSlot status"),
      lockStore.findActiveLocksForDate({ companyId: company._id, date: searchDate, now }),
    ]);

    const occupiedSet = new Set(
      bookings.map((b) => `${String(b.court)}_${String(b.timeSlot)}`),
    );

    // Active fixed weekly turns block their court + timeSlot on the matching
    // weekday. Dates are UTC midnight, so the weekday is derived in UTC.
    const fixedBookings = await FixedBooking.find({
      companyId: company._id,
      weekday: getWeekdayFromDate(searchDate),
      status: "active",
    }).select("court timeSlot");
    for (const fixed of fixedBookings) {
      occupiedSet.add(`${String(fixed.court)}_${String(fixed.timeSlot)}`);
    }

    // An in-progress tournament blocks only its own courts. The club stays open
    // and untouched courts keep their normal availability.
    // Normalize exactly like booking creation (parseDateToUtcMidnight), so both
    // surfaces agree on the calendar day for timezone-qualified inputs.
    const tournamentBlocks = await getBlockedCourtsForDate(company._id, searchDate);
    const blockedCourtIds = new Set(tournamentBlocks.courtIds);

    const baseAvailability = buildAvailabilityPairs({
      courts,
      slots,
      occupiedSet,
      blockedCourtIds,
    });

    const availability = applyLocksToAvailability({
      availability: baseAvailability,
      locks: activeLocks,
      holderId,
      now,
    });

    // Only slots that apply to at least one court are exposed: this keeps the
    // portal grid free of orphan per-court slots. The response shape is
    // unchanged (courts, slots, availability).
    const { general: generalSlots, byCourt: courtSlots } =
      groupSlotsByCourt(slots);
    const effectiveSlots = collectEffectiveSlots(courts, generalSlots, courtSlots);

    return res.json({
      success: true,
      data: {
        closed: false,
        courts,
        slots: effectiveSlots,
        availability,
        blockedCourts: tournamentBlocks.courtIds,
        tournamentBlocks: tournamentBlocks.tournaments,
      },
    });
  } catch (err) {
    console.error("[public.controller]", err);
    return res.status(500).json({ success: false, error: "Error interno" });
  }
};

// POST /api/public/:slug/slot-lock  (público)
// Bloquea temporalmente un turno para el holder que está por reservar.
const acquireSlotLockHandler = async (req, res) => {
  try {
    const company = await resolveCompany(req.params.slug);
    if (!company) {
      return res.status(404).json({ success: false, error: "Club no encontrado" });
    }

    // Bookings paused: clients may still consult availability (grid untouched)
    // but must not lock a slot before trying to book.
    if (await getBookingsPaused(company._id)) {
      return res.status(409).json({
        success: false,
        error: "Las reservas están pausadas por el momento.",
      });
    }

    const { courtId, slotId, date, holderId } = req.body;
    if (!courtId || !slotId || !date || !holderId) {
      return res.status(400).json({
        success: false,
        error: "Cancha, turno, fecha y holderId son requeridos",
      });
    }

    const searchDate = parseDateToUtcMidnight(date);
    if (!searchDate) {
      return res.status(400).json({ success: false, error: "Fecha inválida" });
    }

    // A slot lock is a write: refuse while the closure state is unknown.
    if (!canResolveClosures()) {
      return res.status(503).json({ success: false, error: CLOSURE_UNAVAILABLE_ERROR });
    }

    // A closed day must not reserve a slot lock: refuse before creating one.
    const closure = await isClubClosedForDate(company._id, searchDate);
    if (closure.closed) {
      return res.status(409).json({ success: false, error: "El club está cerrado ese día" });
    }

    const [court, slot] = await Promise.all([
      Court.findOne({ _id: courtId, companyId: company._id, isActive: true }).lean(),
      TimeSlot.findOne({ _id: slotId, companyId: company._id, isActive: true }).lean(),
    ]);
    if (!court) return res.status(404).json({ success: false, error: "Cancha no encontrada" });
    if (!slot) return res.status(404).json({ success: false, error: "Turno no encontrado" });

    const result = await acquireSlotLock({
      companyId: company._id,
      courtId: court._id,
      slotId: slot._id,
      date: searchDate,
      holderId: String(holderId),
      store: createMongooseSlotLockStore(),
    });

    if (!result.ok) {
      if (result.reason === "booked") {
        return res.status(409).json({
          success: false,
          error: "Ese turno ya está reservado",
          code: "SLOT_ALREADY_BOOKED",
        });
      }
      return res.status(409).json({
        success: false,
        error: "Ese turno lo está reservando otra persona, elegí otro",
        code: "SLOT_LOCKED",
      });
    }

    return res.json({
      success: true,
      data: {
        lockId: String(result.lock._id),
        expiresAt: result.expiresAt,
        ttlMs: SLOT_LOCK_TTL_MS,
      },
    });
  } catch (err) {
    console.error("[public.controller]", err);
    return res.status(500).json({ success: false, error: "Error interno" });
  }
};

// DELETE /api/public/:slug/slot-lock/:id  (público)
const releaseSlotLockHandler = async (req, res) => {
  try {
    const company = await resolveCompany(req.params.slug);
    if (!company) {
      return res.status(404).json({ success: false, error: "Club no encontrado" });
    }

    const holderId = req.body?.holderId || req.query?.holderId;
    if (!holderId) {
      return res.status(400).json({ success: false, error: "holderId requerido" });
    }

    const result = await releaseSlotLock({
      companyId: company._id,
      lockId: req.params.id,
      holderId: String(holderId),
      store: createMongooseSlotLockStore(),
    });

    return res.json({ success: true, data: { released: result.ok } });
  } catch (err) {
    console.error("[public.controller]", err);
    return res.status(500).json({ success: false, error: "Error interno" });
  }
};

// Devuelve el teléfono del cliente: propio si tiene, o el del User vinculado
const resolveClientPhone = async (client) => {
  if (client.phone) return client.phone;
  if (!client.linkedUserId) return null;
  const user = await User.findById(client.linkedUserId).lean();
  return user?.phoneNumber || null;
};

const findOrCreateLinkedUser = async (companyId, phone, name, resolveWhatsappId = false, origin = "sistema") => {
  const existing = await User.findOne({ companyId, phoneNumber: phoneMatchQuery(phone) });
  if (existing) {
    if (resolveWhatsappId) {
      const realId = await getWhatsappIdByPhone(phone, companyId);
      if (realId && realId !== existing.whatsappId) {
        existing.whatsappId = realId;
        await existing.save();
      }
    }
    return existing;
  }

  const realId = resolveWhatsappId ? await getWhatsappIdByPhone(phone, companyId) : null;
  return await User.create({
    companyId,
    whatsappId: realId || `${phone}@c.us`,
    name,
    phoneNumber: phone,
    accountOrigin: origin,
  });
};

// GET /api/public/:slug/announcements
const getAnnouncements = async (req, res) => {
  try {
    const company = await resolveCompany(req.params.slug);
    if (!company) {
      return res.status(404).json({ success: false, error: "Club no encontrado" });
    }

    const announcements = await Announcement.find(
      buildActiveAnnouncementsQuery(company._id, new Date()),
    ).sort({ order: 1, createdAt: -1 });

    return res.json({ success: true, data: announcements });
  } catch (err) {
    console.error("[public.controller]", err);
    return res.status(500).json({ success: false, error: "Error interno" });
  }
};

// POST /api/public/:slug/auth/send-otp
const sendOtp = async (req, res) => {
  try {
    const company = await resolveCompany(req.params.slug);
    if (!company) {
      return res.status(404).json({ success: false, error: "Club no encontrado" });
    }

    const { countryCode, localNumber, googleFlow } = req.body;
    if (!countryCode || !localNumber) {
      return res.status(400).json({ success: false, error: "Código de país y número requeridos" });
    }

    const phone = buildNormalizedPhone(countryCode, localNumber);
    if (!phone || phone.length < 7) {
      return res.status(400).json({ success: false, error: "Número de teléfono inválido" });
    }

    // El mismo endpoint sirve para crear cuenta o iniciar sesión: si el
    // teléfono ya existe simplemente se verifica y el usuario entra.
    if (googleFlow) {
      const existingUser = await User.findOne({ companyId: company._id, phoneNumber: phoneMatchQuery(phone) });
      if (existingUser?.accountOrigin === "google") {
        return res.status(409).json({ success: false, error: "Este número ya está vinculado a una cuenta de Google" });
      }
    }

    const code = generateOtp();
    const expiresAt = new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000);

    // Eliminar OTPs previos para ese número
    await OtpVerification.deleteMany({ companyId: company._id, phone });

    await OtpVerification.create({ companyId: company._id, phone, code, expiresAt });

    // Enviar por WhatsApp
    const waTo = `${phone}@c.us`;
    console.log(`[sendOtp] Intentando encolar WhatsApp → to=${waTo} code=${code}`);
    try {
      const result = await enqueueWhatsappCommand({
        companyId: company._id,
        type: COMMAND_TYPES.SEND_MESSAGE,
        payload: {
          to: waTo,
          message:
            `🎾 *${company.name}* — Verificación de cuenta\n\n` +
            `Tu código es: *${code}*\n\n` +
            `Válido por ${OTP_TTL_MINUTES} minutos. No lo compartas con nadie.`,
        },
        requestedBy: null,
      });
      console.log(`[sendOtp] Comando encolado OK → commandId=${result?.command?._id} deduplicated=${result?.deduplicated} fallback=${result?.fallback || "none"}`);
    } catch (wpErr) {
      console.error(`[sendOtp] ERROR al encolar WhatsApp: ${wpErr?.message} | to=${waTo} | code=${code}`);
    }

    return res.json({
      success: true,
      data: { masked: maskPhone(phone) },
    });
  } catch (err) {
    console.error("[public.controller]", err);
    return res.status(500).json({ success: false, error: "Error interno" });
  }
};

// POST /api/public/:slug/auth/verify-otp
// Verifies the code. If the phone already belongs to a client (ClientAccount or
// a User created by the WhatsApp bot) it logs in directly; otherwise it asks
// for the name so the client can complete registration.
const verifyOtp = async (req, res) => {
  try {
    const company = await resolveCompany(req.params.slug);
    if (!company) {
      return res.status(404).json({ success: false, error: "Club no encontrado" });
    }

    const { countryCode, localNumber, otp } = req.body;
    if (!countryCode || !localNumber) {
      return res.status(400).json({ success: false, error: "Código de país y número requeridos" });
    }
    if (!otp) {
      return res.status(400).json({ success: false, error: "Código de verificación requerido" });
    }

    const phone = buildNormalizedPhone(countryCode, localNumber);
    if (!phone || phone.length < 7) {
      return res.status(400).json({ success: false, error: "Número de teléfono inválido" });
    }

    const otpCheck = await verifyOtpCode({ companyId: company._id, phone, code: otp, OtpVerification });
    if (!otpCheck.valid) {
      return res.status(400).json({ success: false, error: otpCheck.reason });
    }

    const resolution = await resolveClientByVerifiedPhone({
      companyId: company._id,
      phone,
      models: { ClientAccount, User },
    });

    if (resolution.kind === "needs_name") {
      // Keep the OTP valid so complete-registration can consume it after the
      // client provides a name.
      return res.json({ success: true, data: { needsName: true, phone } });
    }

    await otpCheck.otp.updateOne({ used: true });

    return res.json({
      success: true,
      data: {
        token: signClientToken(resolution.client, company._id),
        client: clientPayload(resolution.client),
      },
    });
  } catch (err) {
    console.error("[public.controller]", err);
    return res.status(500).json({ success: false, error: "Error interno" });
  }
};

// POST /api/public/:slug/auth/complete-registration
// Completes a brand-new client: verifies the OTP again, creates User +
// ClientAccount and returns the session token.
const completeRegistration = async (req, res) => {
  try {
    const company = await resolveCompany(req.params.slug);
    if (!company) {
      return res.status(404).json({ success: false, error: "Club no encontrado" });
    }

    const { name, countryCode, localNumber, otp } = req.body;
    if (!name || !String(name).trim()) {
      return res.status(400).json({ success: false, error: "Nombre requerido" });
    }
    if (!countryCode || !localNumber) {
      return res.status(400).json({ success: false, error: "Código de país y número requeridos" });
    }
    if (!otp) {
      return res.status(400).json({ success: false, error: "Código de verificación requerido" });
    }

    const phone = buildNormalizedPhone(countryCode, localNumber);
    if (!phone || phone.length < 7) {
      return res.status(400).json({ success: false, error: "Número de teléfono inválido" });
    }

    const otpCheck = await verifyOtpCode({ companyId: company._id, phone, code: otp, OtpVerification });
    if (!otpCheck.valid) {
      return res.status(400).json({ success: false, error: otpCheck.reason });
    }

    // The number may have been registered between verify-otp and this call.
    const resolution = await resolveClientByVerifiedPhone({
      companyId: company._id,
      phone,
      models: { ClientAccount, User },
    });

    const client = resolution.kind === "login"
      ? resolution.client
      : await createClientRegistration({
        companyId: company._id,
        phone,
        name,
        models: { ClientAccount, User },
        origin: "sistema",
      });

    await otpCheck.otp.updateOne({ used: true });

    return res.status(201).json({
      success: true,
      data: {
        token: signClientToken(client, company._id),
        client: clientPayload(client),
      },
    });
  } catch (err) {
    console.error("[public.controller]", err);
    return res.status(500).json({ success: false, error: "Error interno" });
  }
};

// POST /api/public/:slug/auth/google
const googleAuth = async (req, res) => {
  try {
    const company = await resolveCompany(req.params.slug);
    if (!company) {
      return res.status(404).json({ success: false, error: "Club no encontrado" });
    }

    const { idToken, countryCode, localNumber, otp } = req.body;
    if (!idToken) {
      return res.status(400).json({ success: false, error: "idToken requerido" });
    }

    let googleUser;
    try {
      googleUser = await verifyFirebaseIdToken(idToken);
    } catch {
      return res.status(401).json({ success: false, error: "Token de Google inválido" });
    }

    const { email, name } = googleUser;
    if (!email) {
      return res.status(400).json({ success: false, error: "La cuenta de Google no tiene email" });
    }

    const emailNorm = email.toLowerCase();

    let client = await ClientAccount.findOne({ companyId: company._id, email: emailNorm });
    const isNew = !client;

    if (isNew) {
      // ¿Ya existe una cuenta Google verificada con este email en otro club?
      const existingElsewhere = await ClientAccount.findOne({
        email: emailNorm,
        googleAuth: true,
        companyId: { $ne: company._id },
      }).lean();

      if (existingElsewhere) {
        // Auto-crear sin pedir teléfono nuevamente
        const sourcePhone = existingElsewhere.phone || "";
        const phoneTaken = sourcePhone
          ? await ClientAccount.findOne({ companyId: company._id, phone: phoneMatchQuery(sourcePhone) })
          : null;

        client = await ClientAccount.create({
          companyId: company._id,
          name: existingElsewhere.name,
          email: emailNorm,
          ...(sourcePhone && !phoneTaken ? { phone: sourcePhone } : {}),
          passwordHash: "",
          googleAuth: true,
        });

        if (sourcePhone) {
          const linkedUserId = phoneTaken?.linkedUserId
            ?? (await findOrCreateLinkedUser(company._id, sourcePhone, existingElsewhere.name, false, "google"))._id;
          client.linkedUserId = linkedUserId;
          await client.save();
        }

        return res.status(200).json({
          success: true,
          data: { token: signClientToken(client, company._id), client: clientPayload(client) },
        });
      }

      // Cuenta nueva — Google no saltea la verificación del teléfono
      const googlePlan = planGoogleAuth({
        phoneProvided: Boolean(countryCode && localNumber),
        otpProvided: Boolean(otp),
      });
      if (googlePlan === "needs_phone") {
        return res.status(200).json({
          success: true,
          data: { needsPhone: true, name, email: emailNorm },
        });
      }
      if (googlePlan === "needs_otp") {
        return res.status(400).json({ success: false, error: "Código de verificación requerido" });
      }

      const phone = buildNormalizedPhone(countryCode, localNumber);
      if (!phone || phone.length < 7) {
        return res.status(400).json({ success: false, error: "Número de teléfono inválido" });
      }

      const otpCheck = await verifyOtpCode({ companyId: company._id, phone, code: otp, OtpVerification });
      if (!otpCheck.valid) {
        return res.status(400).json({ success: false, error: otpCheck.reason });
      }
      await otpCheck.otp.updateOne({ used: true });

      const phoneTaken = await ClientAccount.findOne({ companyId: company._id, phone: phoneMatchQuery(phone) });
      if (phoneTaken?.googleAuth) {
        return res.status(409).json({ success: false, error: "Ya existe una cuenta de Google con ese teléfono" });
      }

      // El nombre se preserva del perfil existente (User o ClientAccount por teléfono); fallback al de Google
      const existingUserForPhone = await User.findOne({ companyId: company._id, phoneNumber: phoneMatchQuery(phone) });
      const clientName = existingUserForPhone?.name || phoneTaken?.name || name || emailNorm.split("@")[0];

      // Si ya hay un ClientAccount con ese teléfono (email/contraseña), la cuenta Google
      // se crea sin teléfono para respetar la unicidad, pero se vincula al mismo User
      client = await ClientAccount.create({
        companyId: company._id,
        name: clientName,
        email: emailNorm,
        ...(phoneTaken ? {} : { phone }),
        passwordHash: "",
        googleAuth: true,
      });

      const linkedUserId = phoneTaken?.linkedUserId
        ?? (await findOrCreateLinkedUser(company._id, phone, clientName, true, "google"))._id;
      client.linkedUserId = linkedUserId;
      await client.save();
    } else if (!client.phone && countryCode && localNumber && otp) {
      // Cuenta existente sin teléfono — verificar y actualizar
      const phone = buildNormalizedPhone(countryCode, localNumber);
      const otpCheck = await verifyOtpCode({ companyId: company._id, phone, code: otp, OtpVerification });
      if (!otpCheck.valid) {
        return res.status(400).json({ success: false, error: otpCheck.reason });
      }
      const phoneTaken = await ClientAccount.findOne({ companyId: company._id, phone: phoneMatchQuery(phone), _id: { $ne: client._id } });
      if (phoneTaken?.googleAuth) {
        return res.status(409).json({ success: false, error: "Ya existe una cuenta de Google con ese teléfono" });
      }
      await otpCheck.otp.updateOne({ used: true });
      // Si hay otra cuenta con ese teléfono (email/contraseña), no tomar el número
      // pero sí vincular al mismo User
      if (!phoneTaken) client.phone = phone;
      const linkedUserId = phoneTaken?.linkedUserId
        ?? (await findOrCreateLinkedUser(company._id, phone, client.name, true))._id;
      client.linkedUserId = linkedUserId;
      await client.save();
    } else if (!client.phone && !client.linkedUserId) {
      // Cuenta sin teléfono ni vínculo aún — pedir teléfono
      return res.status(200).json({
        success: true,
        data: {
          needsPhone: true,
          name: client.name,
          email: client.email,
          token: signClientToken(client, company._id),
        },
      });
    }

    return res.status(isNew ? 201 : 200).json({
      success: true,
      data: {
        token: signClientToken(client, company._id),
        client: clientPayload(client),
        isNew,
        needsPhone: false,
      },
    });
  } catch (err) {
    console.error("[public.controller]", err);
    return res.status(500).json({ success: false, error: "Error interno" });
  }
};

// GET /api/public/:slug/auth/me  (requiere protectClient)
const getMe = async (req, res) => {
  try {
    const client = await ClientAccount.findById(req.clientUser.id).select("-passwordHash");
    if (!client || !client.isActive) {
      return res.status(404).json({ success: false, error: "Cuenta no encontrada" });
    }
    return res.json({ success: true, data: clientPayload(client) });
  } catch (err) {
    console.error("[public.controller]", err);
    return res.status(500).json({ success: false, error: "Error interno" });
  }
};

// PUT /api/public/:slug/auth/me/phone  (requiere protectClient)
const updatePhone = async (req, res) => {
  try {
    const company = await resolveCompany(req.params.slug);
    if (!company) {
      return res.status(404).json({ success: false, error: "Club no encontrado" });
    }

    const { countryCode, localNumber, otp } = req.body;
    if (!countryCode || !localNumber || !otp) {
      return res.status(400).json({ success: false, error: "Teléfono y código de verificación requeridos" });
    }

    const phone = buildNormalizedPhone(countryCode, localNumber);
    if (!phone || phone.length < 7) {
      return res.status(400).json({ success: false, error: "Número de teléfono inválido" });
    }

    const otpCheck = await verifyOtpCode({ companyId: company._id, phone, code: otp, OtpVerification });
    if (!otpCheck.valid) {
      return res.status(400).json({ success: false, error: otpCheck.reason });
    }

    const phoneTaken = await ClientAccount.findOne({
      companyId: company._id,
      phone: phoneMatchQuery(phone),
      _id: { $ne: req.clientUser.id },
    });
    if (phoneTaken) {
      return res.status(409).json({ success: false, error: "Ya existe una cuenta con ese teléfono" });
    }

    await otpCheck.otp.updateOne({ used: true });

    const client = await ClientAccount.findByIdAndUpdate(
      req.clientUser.id,
      { phone },
      { new: true },
    );
    if (!client) return res.status(404).json({ success: false, error: "Cuenta no encontrada" });

    return res.json({ success: true, data: clientPayload(client) });
  } catch (err) {
    console.error("[public.controller]", err);
    return res.status(500).json({ success: false, error: "Error interno" });
  }
};

// POST /api/public/:slug/bookings  (requiere protectClient)
const createClientBooking = async (req, res) => {
  try {
    const company = await resolveCompany(req.params.slug);
    if (!company) {
      return res.status(404).json({ success: false, error: "Club no encontrado" });
    }

    if (String(req.clientUser.companyId) !== String(company._id)) {
      return res.status(403).json({ success: false, error: "No autorizado para este club" });
    }

    // Bookings paused: clients keep read access to the grid but cannot create
    // bookings. The admin booking flow is a separate controller and stays open.
    if (await getBookingsPaused(company._id)) {
      return res.status(409).json({
        success: false,
        error: "Las reservas están pausadas por el momento.",
      });
    }

    const { courtId, slotId, date, holderId } = req.body;
    if (!courtId || !slotId || !date) {
      return res.status(400).json({ success: false, error: "Cancha, turno y fecha son requeridos" });
    }

    const searchDate = parseDateToUtcMidnight(date);
    if (!searchDate) {
      return res.status(400).json({ success: false, error: "Fecha inválida" });
    }

    // No Booking write may proceed while the closure state is unknown.
    if (!canResolveClosures()) {
      return res.status(503).json({ success: false, error: CLOSURE_UNAVAILABLE_ERROR });
    }

    const closure = await isClubClosedForDate(company._id, searchDate);
    if (closure.closed) {
      return res.status(409).json({ success: false, error: "El club está cerrado ese día" });
    }

    const [court, slot, client] = await Promise.all([
      Court.findOne({ _id: courtId, companyId: company._id, isActive: true }),
      TimeSlot.findOne({ _id: slotId, companyId: company._id, isActive: true }),
      ClientAccount.findById(req.clientUser.id),
    ]);

    if (!court) return res.status(404).json({ success: false, error: "Cancha no encontrada" });
    if (!slot) return res.status(404).json({ success: false, error: "Turno no encontrado" });
    if (!client) return res.status(404).json({ success: false, error: "Cuenta no encontrada" });

    const clientPhone = await resolveClientPhone(client);
    if (!clientPhone) {
      return res.status(400).json({ success: false, error: "Debés verificar tu teléfono antes de reservar" });
    }

    // Chequear si el cliente está suspendido en el sistema (por WhatsApp/admin)
    const suspendedUser = await User.findOne({
      companyId: company._id,
      phoneNumber: clientPhone,
      isSuspended: true,
    });
    if (suspendedUser) {
      return res.status(403).json({
        success: false,
        error: "Tu cuenta está suspendida. Comunicate con el club para más información.",
      });
    }

    // A write must never proceed while tournament blocking cannot be resolved:
    // Mongoose would buffer it and commit after the reconnect.
    if (!canResolveTournamentBlocks()) {
      return res.status(503).json({
        success: false,
        error: "No podemos verificar la disponibilidad por un problema técnico. Intentá nuevamente en unos minutos.",
      });
    }

    // An in-progress tournament owns this court for the whole day. Refuse before
    // any Booking write (including fixed-turn materialization).
    if (await isCourtBlockedByTournament(company._id, court._id, searchDate)) {
      return res.status(409).json({
        success: false,
        error: "La cancha está ocupada por un torneo en curso.",
      });
    }

    await materializeFixedBookingsForDate({ companyId: company._id, searchDate });

    const existing = await Booking.findOne({
      companyId: company._id,
      court: court._id,
      date: searchDate,
      timeSlot: slot._id,
      status: { $nin: ["cancelado"] },
    });
    if (existing) {
      return res.status(409).json({ success: false, error: "Ese turno ya está reservado" });
    }

    // A fixed weekly turn holds this court+slot: do not create a booking on it.
    const conflictingFixed = await findConflictingFixedForBooking({
      companyId: company._id,
      date: searchDate,
      courtId: court._id,
      timeSlotId: slot._id,
    });
    if (conflictingFixed) {
      return res.status(409).json({
        success: false,
        error: "Ese horario es un turno fijo y no está disponible.",
      });
    }

    const depositSettings = await getDepositSettings(company._id);
    // The exemption rides the already-loaded settings doc: no extra query.
    // A phone in the exempt list falls back to the direct `reservado` flow.
    const depositEnabled =
      Boolean(depositSettings?.depositEnabled) &&
      Number(depositSettings?.depositAmount) > 0 &&
      !isPhoneExempt(depositSettings?.depositExemptPhones, clientPhone);

    // How the seña is collected. `transfer` (the default) needs no
    // MercadoPago: the client pays the club directly and the admin confirms.
    const depositMethod =
      depositSettings?.depositMethod === "mercadopago"
        ? "mercadopago"
        : "transfer";

    const bookingFields = {
      clientName: client.name,
      clientPhone,
      status: "reservado",
      paymentStatus: "pendiente",
      finalPrice: slot.price || 0,
      isFixed: false,
    };

    // Deposits enabled: hold the court as `pendiente_seña` and store the seña.
    if (depositEnabled) {
      Object.assign(
        bookingFields,
        buildDepositFields({ settings: depositSettings, method: depositMethod }),
      );
    }

    let booking;
    try {
      booking = await Booking.create({
        companyId: company._id,
        court: court._id,
        date: searchDate,
        timeSlot: slot._id,
        ...bookingFields,
      });
    } catch (createErr) {
      if (createErr.code !== 11000) throw createErr;

      // El índice único incluye el doc cancelado — reusar ese documento
      const cancelled = await Booking.findOne({
        companyId: company._id,
        court: court._id,
        date: searchDate,
        timeSlot: slot._id,
        status: "cancelado",
      });
      if (!cancelled) {
        return res.status(409).json({ success: false, error: "Ese turno ya está reservado" });
      }
      cancelled.set(bookingFields);
      booking = await cancelled.save();
    }

    const populated = await Booking.findById(booking._id)
      .populate("court")
      .populate("timeSlot");

    // The slot is booked now: release any temporary lock for it.
    await createMongooseSlotLockStore()
      .deleteLocksForSlot({
        companyId: company._id,
        courtId: court._id,
        slotId: slot._id,
        date: searchDate,
      })
      .catch((lockErr) => {
        console.error("[createClientBooking] No se pudo liberar el slot lock:", lockErr?.message);
      });

    // Confirmar el turno al cliente por WhatsApp. Best-effort: si el encolado
    // falla, la reserva ya está persistida y se responde 201 igual.
    let depositInfo = null;
    let paymentInfo = null;
    let transferInfo = null;

    if (depositEnabled) {
      const depositExpiresAt = populated.deposit?.expiresAt || null;
      depositInfo = {
        required: populated.deposit?.required ?? true,
        status: populated.deposit?.status || "pendiente",
        amount: depositSettings.depositAmount,
        expiresAt: depositExpiresAt,
        method: depositMethod,
      };

      if (depositMethod === "mercadopago") {
        // Best-effort link: the booking is already pending, so a transient MP
        // failure must not roll it back; the payment-link endpoint can
        // regenerate.
        paymentInfo = { initPoint: "" };
        try {
          const link = await buildDepositPaymentLink({
            companyId: company._id,
            booking: populated,
            settings: depositSettings,
            notificationUrl: process.env.MERCADOPAGO_NOTIFICATION_URL || undefined,
          });
          paymentInfo = { initPoint: link.initPoint };
        } catch (depositErr) {
          console.error(
            "[createClientBooking] No se pudo generar el link de seña:",
            depositErr?.message || depositErr,
          );
        }

        await notifyDepositPending({
          booking: populated,
          companyId: company._id,
          initPoint: paymentInfo.initPoint,
        }).catch((notifyErr) => {
          console.error(
            "[createClientBooking] No se pudo notificar la seña pendiente:",
            notifyErr?.message || notifyErr,
          );
        });
      } else {
        // Transfer mode: NO MercadoPago preference/link is minted. The client
        // transfers the seña to the club alias/CBU and sends the proof by
        // WhatsApp; the admin marks "Seña recibida" to confirm the booking.
        paymentInfo = null;
        transferInfo = {
          amount: depositSettings.depositAmount,
          alias: depositSettings.depositAlias || "",
          cbu: depositSettings.depositCbu || "",
          holder: depositSettings.depositHolder || "",
        };

        // The client gets the transfer instructions by WhatsApp too (alias,
        // amount, "send the receipt here"): fully automatic, no empty link.
        await notifyDepositPending({
          booking: populated,
          companyId: company._id,
          initPoint: "",
          transfer: transferInfo,
        }).catch((notifyErr) => {
          console.error(
            "[createClientBooking] No se pudo notificar la seña pendiente (transfer):",
            notifyErr?.message || notifyErr,
          );
        });
      }
    } else {
      await sendBookingWhatsappConfirmation({
        companyId: company._id,
        clientPhone,
        client,
        court: populated.court,
        slot: populated.timeSlot,
        date: toIsoDateString(searchDate),
      });
    }

    const responseData = { ...populated.toObject(), date: toIsoDateString(populated.date) };
    if (depositEnabled) {
      responseData.deposit = depositInfo;
      responseData.payment = paymentInfo;
      if (transferInfo) {
        responseData.transfer = transferInfo;
      }
    }

    return res.status(201).json({
      success: true,
      data: responseData,
    });
  } catch (err) {
    console.error("[public.controller]", err);
    return res.status(500).json({ success: false, error: "Error interno" });
  }
};

// GET /api/public/:slug/bookings  (requiere protectClient)
const getMyBookings = async (req, res) => {
  try {
    const company = await resolveCompany(req.params.slug);
    if (!company) {
      return res.status(404).json({ success: false, error: "Club no encontrado" });
    }

    if (String(req.clientUser.companyId) !== String(company._id)) {
      return res.status(403).json({ success: false, error: "No autorizado para este club" });
    }

    const client = await ClientAccount.findById(req.clientUser.id);
    if (!client) return res.status(404).json({ success: false, error: "Cuenta no encontrada" });

    const clientPhone = await resolveClientPhone(client);
    if (!clientPhone) {
      return res.json({ success: true, data: { upcoming: [], history: [] } });
    }

    const todayStart = todayUtcMidnightInTimezone(TIMEZONE);
    const historyFrom = new Date(todayStart);
    historyFrom.setUTCDate(historyFrom.getUTCDate() - 60); // últimos 60 días

    const [upcoming, history] = await Promise.all([
      Booking.find({
        companyId: company._id,
        clientPhone: phoneMatchQuery(clientPhone),
        status: { $nin: ["cancelado"] },
        date: { $gte: todayStart },
      }).populate("court").populate("timeSlot").sort({ date: 1 }),

      Booking.find({
        companyId: company._id,
        clientPhone: phoneMatchQuery(clientPhone),
        date: { $gte: historyFrom, $lt: todayStart },
      }).populate("court").populate("timeSlot").sort({ date: -1 }).limit(30),
    ]);

    const fmt = (b) => ({ ...b.toObject(), date: toIsoDateString(b.date) });

    return res.json({
      success: true,
      data: {
        upcoming: upcoming.map(fmt),
        history: history.map(fmt),
      },
    });
  } catch (err) {
    console.error("[public.controller]", err);
    return res.status(500).json({ success: false, error: "Error interno" });
  }
};

// DELETE /api/public/:slug/bookings/:id  (requiere protectClient)
const cancelMyBooking = async (req, res) => {
  try {
    const company = await resolveCompany(req.params.slug);
    if (!company) {
      return res.status(404).json({ success: false, error: "Club no encontrado" });
    }

    const client = await ClientAccount.findById(req.clientUser.id);
    if (!client) return res.status(404).json({ success: false, error: "Cuenta no encontrada" });

    const clientPhone = await resolveClientPhone(client);
    const booking = await Booking.findOne({
      _id: req.params.id,
      companyId: company._id,
      clientPhone: phoneMatchQuery(clientPhone),
    });

    if (!booking) {
      return res.status(404).json({ success: false, error: "Reserva no encontrada" });
    }
    if (booking.status === "cancelado") {
      return res.status(409).json({ success: false, error: "La reserva ya está cancelada" });
    }

    // A paid seña cannot be self-cancelled from the portal: the club must
    // handle it (refund/penalty). Return 409 with the club's bot contact so the
    // UI can route the client to WhatsApp or a phone call. This gate sits
    // before any cancellation side effect, so a blocked attempt never mutates
    // the booking nor notifies the admin.
    if (booking.deposit?.status === "pagado") {
      const contactPhone = await resolveClubContactPhone(company._id);
      return res.status(409).json({
        success: false,
        error: "CANCEL_REQUIRES_ADMIN",
        contactPhone,
      });
    }

    const slot = await TimeSlot.findById(booking.timeSlot).lean();
    const cancellationLockHours = await getCancellationLockHours(company._id);
    if (cancellationLockHours > 0 && slot) {
      const dateStr = toIsoDateString(booking.date);
      const minutesUntilStart = getMinutesUntilSlotStart(dateStr, slot.startTime);
      if (minutesUntilStart < cancellationLockHours * 60) {
        return res.status(409).json({
          success: false,
          error: `No podés cancelar con menos de ${cancellationLockHours} hora${cancellationLockHours !== 1 ? "s" : ""} de anticipación`,
          code: "CANCELLATION_BLOCKED_WINDOW",
          data: { cancellationLockHours },
        });
      }
    }

    booking.status = "cancelado";
    // A booking cancelled within policy: a paid seña is flagged refundable
    // (admin executes the refund — O1); an unpaid hold has nothing to refund.
    const depositPatch = markRefundableOnCancel(booking);
    if (depositPatch.deposit) {
      booking.deposit = depositPatch.deposit;
    }
    await booking.save();

    // Notificar al admin por WhatsApp
    const [adminPhone, courtDoc] = await Promise.all([
      getCancellationContactPhone(company._id),
      Court.findById(booking.court).lean(),
    ]);

    if (adminPhone) {
      const dateStr = formatBookingDateShort(booking.date);
      const timeStr = slot?.startTime || "";
      const courtName = courtDoc?.name || "";
      const message =
        `❌ *Turno cancelado desde el portal*\n\n` +
        `👤 Cliente: ${booking.clientName}\n` +
        `📅 Fecha: ${dateStr}\n` +
        `🕐 Hora: ${timeStr}\n` +
        `🎾 Cancha: ${courtName}`;

      enqueueWhatsappCommand({
        companyId: company._id,
        type: COMMAND_TYPES.SEND_MESSAGE,
        payload: { to: `${adminPhone}@c.us`, message },
        requestedBy: null,
      }).catch((err) => {
        console.error("[cancelMyBooking] Error enviando WhatsApp al admin:", err?.message);
      });
    }

    // Notificar al grupo de cancelaciones si está configurado
    enqueueWhatsappCommand({
      companyId: company._id,
      type: COMMAND_TYPES.NOTIFY_CANCELLATION_GROUP,
      payload: {
        booking: { date: booking.date, timeSlot: { startTime: slot?.startTime || "" } },
        time: slot?.startTime || "",
        courtName: courtDoc?.name || null,
        cancelledBy: "cliente (portal)",
      },
    }).catch((err) => {
      console.error("[cancelMyBooking] Error notificando grupo:", err?.message);
    });

    return res.json({ success: true });
  } catch (err) {
    console.error("[public.controller]", err);
    return res.status(500).json({ success: false, error: "Error interno" });
  }
};

// Booking statuses that may (re)generate a deposit payment link.
const LINK_ALLOWED_STATUSES = new Set(["reservado", "pendiente_seña"]);

// POST /api/public/:slug/bookings/:id/payment-link  (requiere protectClient)
const createPaymentLink = async (req, res) => {
  try {
    const company = await resolveCompany(req.params.slug);
    if (!company) {
      return res.status(404).json({ success: false, error: "Club no encontrado" });
    }

    if (String(req.clientUser.companyId) !== String(company._id)) {
      return res.status(403).json({ success: false, error: "No autorizado para este club" });
    }

    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, error: "Reserva inválida" });
    }

    const client = await ClientAccount.findById(req.clientUser.id);
    if (!client) return res.status(404).json({ success: false, error: "Cuenta no encontrada" });

    const clientPhone = await resolveClientPhone(client);
    if (!clientPhone) {
      return res.status(400).json({ success: false, error: "Debés verificar tu teléfono antes de reservar" });
    }

    const booking = await Booking.findOne({
      _id: req.params.id,
      companyId: company._id,
      clientPhone: phoneMatchQuery(clientPhone),
    });
    if (!booking) {
      return res.status(404).json({ success: false, error: "Reserva no encontrada" });
    }
    // Only a booking awaiting its seña may (re)generate a payment link. The
    // `pendiente_seña` state is introduced in Slice 3; until then `reservado` is
    // the only payable state and a paid/confirmed booking must not mint a link.
    if (!LINK_ALLOWED_STATUSES.has(booking.status)) {
      return res.status(409).json({ success: false, error: "La reserva no admite pago de seña" });
    }
    if (booking.deposit && booking.deposit.status === "pagado") {
      return res.status(409).json({ success: false, error: "La seña ya fue pagada" });
    }
    // A hold whose deadline already passed must not mint a live link; the
    // sweeper will free the court, so a new preference would never be honoured.
    if (
      booking.deposit &&
      booking.deposit.status === "pendiente" &&
      booking.deposit.expiresAt &&
      new Date(booking.deposit.expiresAt).getTime() <= Date.now()
    ) {
      return res.status(409).json({
        success: false,
        error: "La seña venció; el turno ya no admite pago",
        code: "DEPOSIT_EXPIRED",
      });
    }

    const credential = await getActiveCredential(company._id);
    if (!credential) {
      return res.status(409).json({
        success: false,
        error: "MercadoPago no está configurado para este club",
        code: "DEPOSIT_NOT_CONFIGURED",
      });
    }

    const settings = await getDepositSettings(company._id);
    if (!settings.depositEnabled || settings.depositAmount <= 0) {
      return res.status(409).json({
        success: false,
        error: "La seña no está habilitada para este club",
        code: "DEPOSIT_NOT_CONFIGURED",
      });
    }
    // An exempt client never owes a seña: refuse to mint a link even if the
    // booking slipped into a payable state. Guards against charging an exempt
    // booking.
    if (isPhoneExempt(settings.depositExemptPhones, clientPhone)) {
      return res.status(409).json({
        success: false,
        error: "Esta reserva no requiere seña",
        code: "DEPOSIT_NOT_REQUIRED",
      });
    }

    // Optional club/portal return URL. Without it MercadoPago uses the
    // dashboard-configured back URLs; notification_url is what delivers the
    // webhook and is always forwarded when configured.
    const backUrl = process.env.MERCADOPAGO_BACK_URL || undefined;
    const backUrls = backUrl
      ? { success: backUrl, failure: backUrl, pending: backUrl }
      : undefined;

    const preference = await createDepositPreference(
      {
        companyId: company._id,
        booking,
        depositAmount: settings.depositAmount,
        backUrls,
        notificationUrl: process.env.MERCADOPAGO_NOTIFICATION_URL || undefined,
        expiresAt: booking.deposit?.expiresAt || undefined,
      },
      { credential },
    );

    return res.status(200).json({
      success: true,
      data: {
        initPoint: preference.initPoint,
        preferenceId: preference.preferenceId,
        amount: settings.depositAmount,
      },
    });
  } catch (err) {
    if (err instanceof CryptoConfigError || err?.code === "CRYPTO_CONFIG_ERROR") {
      return res.status(503).json({
        success: false,
        error: "La encriptación de credenciales de pago no está configurada.",
      });
    }
    if (err && err.code === "MERCADOPAGO_ERROR") {
      return res.status(err.statusCode || 502).json({
        success: false,
        error: "No se pudo generar el link de pago. Intentá nuevamente.",
      });
    }
    console.error("[public.controller]", err);
    return res.status(500).json({ success: false, error: "Error interno" });
  }
};

module.exports = {
  getClubInfo,
  getAvailability,
  getAnnouncements,
  acquireSlotLockHandler,
  releaseSlotLockHandler,
  sendOtp,
  verifyOtp,
  completeRegistration,
  googleAuth,
  getMe,
  updatePhone,
  createClientBooking,
  getMyBookings,
  cancelMyBooking,
  createPaymentLink,
};

// ── Public tournaments (club page) ─────────────────────────────────────────
const tournamentService = require("../services/publicTournament.service");
const scheduleService = require("../services/tournamentSchedule.service");

const sendServiceResult = (res, result) =>
  result.ok
    ? res.json({ success: true, data: result.data })
    : res.status(result.status).json({ success: false, error: result.error });

const getPublicTournaments = async (req, res) => {
  try {
    const company = await resolveCompany(req.params.slug);
    if (!company) return res.status(404).json({ success: false, error: "Club no encontrado" });
    const data = await tournamentService.listPublicTournaments({ companyId: company._id });
    return res.json({ success: true, data });
  } catch (err) {
    console.error("[public tournaments] unexpected error", err);
    return res.status(500).json({ success: false, error: "Error interno del servidor" });
  }
};

const getPublicTournament = async (req, res) => {
  try {
    const company = await resolveCompany(req.params.slug);
    if (!company) return res.status(404).json({ success: false, error: "Club no encontrado" });
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ success: false, error: "Torneo no encontrado" });
    }
    const result = await tournamentService.getPublicTournament({ companyId: company._id, id: req.params.id });
    return sendServiceResult(res, result);
  } catch (err) {
    console.error("[public tournament] unexpected error", err);
    return res.status(500).json({ success: false, error: "Error interno del servidor" });
  }
};

const getPublicRanking = async (req, res) => {
  try {
    const company = await resolveCompany(req.params.slug);
    if (!company) return res.status(404).json({ success: false, error: "Club no encontrado" });
    const result = await tournamentService.getClubRanking({ companyId: company._id });
    return sendServiceResult(res, result);
  } catch (err) {
    console.error("[public ranking] unexpected error", err);
    return res.status(500).json({ success: false, error: "Error interno del servidor" });
  }
};

// Client-only: a logged-in player manages the free time of their own pair.
const scopeClientToClub = async (req, res) => {
  const company = await resolveCompany(req.params.slug);
  if (!company) {
    res.status(404).json({ success: false, error: "Club no encontrado" });
    return null;
  }
  if (String(req.clientUser.companyId) !== String(company._id)) {
    res.status(403).json({ success: false, error: "No tenés acceso a este club" });
    return null;
  }
  return company;
};

const getMyTournamentPairs = async (req, res) => {
  try {
    const company = await scopeClientToClub(req, res);
    if (!company) return undefined;
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ success: false, error: "Torneo no encontrado" });
    }
    const result = await scheduleService.listMyPairs({
      companyId: company._id,
      tournamentId: req.params.id,
      clientAccountId: req.clientUser.id,
    });
    return sendServiceResult(res, result);
  } catch (err) {
    console.error("[public tournament pairs] unexpected error", err);
    return res.status(500).json({ success: false, error: "Error interno del servidor" });
  }
};

const saveMyTournamentAvailability = async (req, res) => {
  try {
    const company = await scopeClientToClub(req, res);
    if (!company) return undefined;
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ success: false, error: "Torneo no encontrado" });
    }
    const result = await scheduleService.saveMyAvailability({
      companyId: company._id,
      tournamentId: req.params.id,
      clientAccountId: req.clientUser.id,
      teamId: req.params.teamId,
      input: req.body || {},
    });
    return sendServiceResult(res, result);
  } catch (err) {
    console.error("[public tournament availability] unexpected error", err);
    return res.status(500).json({ success: false, error: "Error interno del servidor" });
  }
};

module.exports.getMyTournamentPairs = getMyTournamentPairs;
module.exports.saveMyTournamentAvailability = saveMyTournamentAvailability;

module.exports.getPublicTournaments = getPublicTournaments;
module.exports.getPublicTournament = getPublicTournament;
module.exports.getPublicRanking = getPublicRanking;
