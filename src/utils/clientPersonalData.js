'use strict';

// Validates the personal data captured when a club client is created.
// Returns an error message, or null when the input is acceptable.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GENDERS = ['femenino', 'masculino', 'otro', ''];

const validateClientPersonalData = ({ email, birthDate, gender } = {}) => {
  if (email && !EMAIL_PATTERN.test(String(email).trim())) return 'Email inválido';

  if (birthDate) {
    const date = new Date(birthDate);
    if (Number.isNaN(date.getTime()) || date > new Date()) return 'Fecha de nacimiento inválida';
  }

  if (gender !== undefined && !GENDERS.includes(gender)) return 'Género inválido';

  return null;
};

module.exports = { validateClientPersonalData };
