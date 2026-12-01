'use strict';

// Resolves tournament team players against the club's clients.
//
// Pure on purpose: database lookups are injected, so the rules are tested
// without MongoDB. The tournament service passes tenant-scoped queries.
//
// Rules (see 02-DOCS/wiki/sdd/tournament-client-players/spec.md):
//   R1  A linked player takes name and phone from the client.
//   R2  An unlinked player with a phone is linked to a client with that phone.
//   R3  Otherwise the player stays unlinked with the typed name and phone.

const { phoneCandidates, isQaUser } = require('../utils/phoneMatch');

const SLOTS = ['player1', 'player2'];

const linkedPatch = (slot, user) => ({
  [`${slot}UserId`]: user._id,
  [`${slot}Name`]: user.name,
  [`${slot}Phone`]: user.phoneNumber || '',
});

const resolveSlot = async (slot, data, lookups) => {
  const userId = data[`${slot}UserId`];

  // R1: an explicit link wins over anything typed.
  if (userId) {
    const user = await lookups.findUserById(userId);
    if (!user) return { error: 'Jugador no encontrado en el club.' };
    return { patch: linkedPatch(slot, user) };
  }

  // R2: match an existing client by phone. QA artefacts never match.
  const candidates = phoneCandidates(data[`${slot}Phone`]);
  if (candidates.length) {
    const matches = await lookups.findUsersByPhones(candidates);
    const user = (matches || []).find((candidate) => !isQaUser(candidate));
    if (user) return { patch: linkedPatch(slot, user) };
  }

  // R3: unlinked, keep what was typed.
  return { patch: {} };
};

// Returns `{ data, error }`. `data` is the input with resolved player fields.
const resolvePlayers = async ({ data, lookups }) => {
  let resolved = { ...data };
  for (const slot of SLOTS) {
    const { patch, error } = await resolveSlot(slot, resolved, lookups);
    if (error) return { data: null, error };
    resolved = { ...resolved, ...patch };
  }
  return { data: resolved, error: null };
};

module.exports = { resolvePlayers };
