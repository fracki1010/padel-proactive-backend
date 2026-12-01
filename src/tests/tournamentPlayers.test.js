'use strict';

// Pure tests for the tournament player resolver (spec R1–R3).
// Lookups are stubs, so these run without a live MongoDB connection.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { resolvePlayers, applyPlayers } = require('../services/tournamentPlayers');

const club = (overrides = {}) => ({
  _id: 'u-ana',
  name: 'Ana Pérez',
  phoneNumber: '541155551234',
  whatsappId: '',
  ...overrides,
});

// Stub lookups over an in-memory list of club users.
const lookupsFor = (users = []) => ({
  findUserById: async (id) => users.find((user) => user._id === id) || null,
  findUsersByPhones: async (candidates) =>
    users.filter((user) => candidates.includes(user.phoneNumber)),
});

const base = { name: 'Pareja', player1Name: '', player1Phone: '', player2Name: '', player2Phone: '' };

test('R1: a linked player takes name and phone from the client', async () => {
  const lookups = lookupsFor([club()]);
  const { data, error } = await resolvePlayers({
    data: { ...base, player1Name: 'Otro nombre', player1Phone: '000', player1UserId: 'u-ana' },
    lookups,
  });
  assert.equal(error, null);
  assert.equal(data.player1UserId, 'u-ana');
  assert.equal(data.player1Name, 'Ana Pérez');
  assert.equal(data.player1Phone, '541155551234');
});

test('R1: a linked id that is not in the club fails', async () => {
  const { data, error } = await resolvePlayers({
    data: { ...base, player1UserId: 'u-from-other-club' },
    lookups: lookupsFor([club()]),
  });
  assert.equal(data, null);
  assert.equal(error, 'Jugador no encontrado en el club.');
});

test('R2: a typed phone links the matching client and overwrites the typed name', async () => {
  const { data, error } = await resolvePlayers({
    data: { ...base, player2Name: 'Escrito a mano', player2Phone: '1155551234' },
    lookups: lookupsFor([club()]),
  });
  assert.equal(error, null);
  assert.equal(data.player2UserId, 'u-ana');
  assert.equal(data.player2Name, 'Ana Pérez');
});

test('R2: every phone shape of one number matches the same client', async () => {
  // Spec criterion 4 covers the 549, 54 and local shapes. The 0/15 trunk prefix
  // is not handled by the shared normalizer and is out of scope here.
  const shapes = ['+54 9 11 5555-1234', '54 9 11 5555 1234', '1155551234', '541155551234'];
  for (const phone of shapes) {
    const { data } = await resolvePlayers({
      data: { ...base, player1Phone: phone },
      lookups: lookupsFor([club()]),
    });
    assert.equal(data.player1UserId, 'u-ana', `shape ${phone} should match`);
  }
});

test('R2: QA artefacts never match a phone', async () => {
  const qa = club({ _id: 'u-qa', name: 'QA Bot', whatsappId: 'qa-suite:1' });
  const { data } = await resolvePlayers({
    data: { ...base, player1Name: 'Tipeado', player1Phone: '1155551234' },
    lookups: lookupsFor([qa]),
  });
  assert.equal(data.player1UserId, undefined);
  assert.equal(data.player1Name, 'Tipeado');
});

test('R3: a phone with no matching client stays unlinked with the typed values', async () => {
  const { data, error } = await resolvePlayers({
    data: { ...base, player1Name: 'Amigo', player1Phone: '1199998888' },
    lookups: lookupsFor([club()]),
  });
  assert.equal(error, null);
  assert.equal(data.player1UserId, undefined);
  assert.equal(data.player1Name, 'Amigo');
  assert.equal(data.player1Phone, '1199998888');
});

test('R3: no id and no phone means no lookup and no link', async () => {
  let called = false;
  const lookups = {
    findUserById: async () => null,
    findUsersByPhones: async () => {
      called = true;
      return [];
    },
  };
  const { data } = await resolvePlayers({ data: { ...base, player1Name: 'Solo nombre' }, lookups });
  assert.equal(called, false);
  assert.equal(data.player1Name, 'Solo nombre');
});

test('each player is resolved independently', async () => {
  const bruno = club({ _id: 'u-bruno', name: 'Bruno Díaz', phoneNumber: '541144442222' });
  const { data } = await resolvePlayers({
    data: { ...base, player1Phone: '1155551234', player2Phone: '1144442222' },
    lookups: lookupsFor([club(), bruno]),
  });
  assert.equal(data.player1UserId, 'u-ana');
  assert.equal(data.player2UserId, 'u-bruno');
});

// ── applyPlayers: create and update payloads ─────────────────────────────────

test('applyPlayers on create links by phone and keeps the other input fields', async () => {
  const { data, error } = await applyPlayers({
    input: { ...base, name: 'Dupla', player1Name: 'Tipeado', player1Phone: '1155551234' },
    lookups: lookupsFor([club()]),
  });
  assert.equal(error, null);
  assert.equal(data.name, 'Dupla');
  assert.equal(data.player1UserId, 'u-ana');
  assert.equal(data.player1Name, 'Ana Pérez');
});

test('applyPlayers on update that does not touch players runs no lookup', async () => {
  let called = false;
  const lookups = {
    findUserById: async () => { called = true; return null; },
    findUsersByPhones: async () => { called = true; return []; },
  };
  const input = { status: 'withdrawn' };
  const { data, error } = await applyPlayers({ input, current: { ...base, player1UserId: 'u-ana' }, lookups });
  assert.equal(error, null);
  assert.deepEqual(data, input);
  assert.equal(called, false);
});

test('applyPlayers on update refreshes a linked player from the client', async () => {
  const { data } = await applyPlayers({
    input: { player1Name: 'Nombre viejo' },
    current: { ...base, player1UserId: 'u-ana', player1Name: 'Ana P.', player1Phone: '000' },
    lookups: lookupsFor([club()]),
  });
  assert.equal(data.player1Name, 'Ana Pérez');
  assert.equal(data.player1Phone, '541155551234');
});

test('applyPlayers with a null link relinks when the phone matches a client (decision: UI clears the phone on unlink)', async () => {
  const { data } = await applyPlayers({
    input: { player1UserId: null, player1Phone: '1155551234' },
    current: { ...base, player1UserId: 'u-ana' },
    lookups: lookupsFor([club()]),
  });
  assert.equal(data.player1UserId, 'u-ana');
});

test('applyPlayers propagates a link to a client outside the club as an error', async () => {
  const { data, error } = await applyPlayers({
    input: { ...base, name: 'Dupla', player1UserId: 'u-other' },
    lookups: lookupsFor([club()]),
  });
  assert.equal(data, null);
  assert.equal(error, 'Jugador no encontrado en el club.');
});
