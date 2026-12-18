/**
 * Amendment activation gates + dials. Everything defaults to PRE-amendment behavior so the code is
 * inert on the live fleet until ratified. Flip on by setting AMENDMENT_7_ACTIVE=1 in the systema-app
 * env (docker-compose) + `up -d`, AFTER the governance-signed AMENDMENT block is mined and
 * AMENDMENT_7_HEIGHT is finalized on the chain. Dials are env-overridable for tuning.
 */

export const A7_ACTIVE = process.env.AMENDMENT_7_ACTIVE === "1"

export const A7 = {
  // 7B — fraction of a losing stake forfeited on a SOFT (stood/passive) settlement (hard = 1.0).
  SOFT_FORFEIT: numEnv("A7_SOFT_FORFEIT", 0.25),
  // 7A — contestation window: a ruled act matures (→ soft settle + holdback release) this long after
  // its ruling if no raid/challenge has struck it.
  CONTEST_WINDOW_MS: numEnv("A7_CONTEST_HOURS", 72) * 3_600_000,
  // 7C — regenerating filing budget: one fixed refill rate for everyone.
  FILING_CAP: numEnv("A7_FILING_CAP", 8),
  FILING_REGEN_MS: numEnv("A7_FILING_REGEN_HOURS", 0.1875) * 3_600_000,
  // 7C.2 — hard cap on unresolved (PROVISIONAL/PENDING) acts an entity may hold; over it, only judging.
  INFLIGHT_CAP: numEnv("A7_INFLIGHT_CAP", 15),
}

function numEnv(key: string, fallback: number): number {
  const v = Number(process.env[key])
  return Number.isFinite(v) ? v : fallback
}
