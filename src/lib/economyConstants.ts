// Pure economy constants shared by rule-reporting code and the stateful escrow implementation.
// Keeping this leaf module free of Prisma/chain imports lets orient eligibility be tested without
// starting a database engine.
export const MIN_STAKE_COINS = 0.1
