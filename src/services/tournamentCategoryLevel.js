'use strict';

// The level is the number that starts the category name: "1ra" is the highest,
// so a smaller number is a higher level. Names without a number have no level.
const categoryLevel = (name) => {
  const match = /^\s*(\d+)/.exec(String(name || ''));
  return match ? Number(match[1]) : null;
};

// The highest level already played that is above the target level, or null.
const blockingLevel = (targetLevel, playedLevels) => {
  if (targetLevel === null) return null;
  const higher = playedLevels.filter((level) => level !== null && level < targetLevel);
  return higher.length ? Math.min(...higher) : null;
};

module.exports = { categoryLevel, blockingLevel };
