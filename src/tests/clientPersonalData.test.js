'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { validateClientPersonalData } = require('../utils/clientPersonalData');

test('accepts an empty payload, since every field is optional', () => {
  assert.equal(validateClientPersonalData({}), null);
});

test('accepts a well-formed email, birth date and gender', () => {
  assert.equal(
    validateClientPersonalData({ email: 'ana@mail.com', birthDate: '1990-05-14', gender: 'femenino' }),
    null,
  );
});

test('rejects a malformed email', () => {
  assert.equal(validateClientPersonalData({ email: 'ana@mail' }), 'Email inválido');
});

test('rejects a future or unparseable birth date', () => {
  assert.equal(validateClientPersonalData({ birthDate: '2999-01-01' }), 'Fecha de nacimiento inválida');
  assert.equal(validateClientPersonalData({ birthDate: 'no-es-fecha' }), 'Fecha de nacimiento inválida');
});

test('rejects a gender outside the allowed values', () => {
  assert.equal(validateClientPersonalData({ gender: 'desconocido' }), 'Género inválido');
});
