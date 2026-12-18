import { MIN_JUDGE_STAKE } from "../lib/judge"
import { HAND_SIZE, NUDGE_TTL_HOURS } from "../lib/nudge"
import { MIN_STAKE_COINS, HOLDBACK_RELEASE_MIN_COINS } from "../lib/escrow"

function exactBooleanEnv(name: string, fallback = false): boolean {
  const raw = process.env[name]
  if (raw === undefined) return fallback
  if (raw === "0") return false
  if (raw === "1") return true
  throw new Error(`${name} must be exactly 0 or 1`)
}

function exactPositiveSafeIntegerEnv(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined) return fallback
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new Error(`${name} must be a canonical positive integer`)
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value)) throw new Error(`${name} exceeds the safe-integer range`)
  return value
}

/** Parse a decimal into exact integer units without letting parseFloat/Math.round collapse a
 * nearby or suffixed value onto a constitutional dial. The canonical spelling has no sign,
 * leading zero, trailing fractional zero, exponent, or more precision than the dial records. */
function exactScaledNonNegativeEnv(
  name: string,
  fallback: string,
  decimalPlaces: number,
  maximumUnits = Number.MAX_SAFE_INTEGER,
): number {
  const raw = process.env[name] ?? fallback
  const match = /^(0|[1-9][0-9]*)(?:\.([0-9]*[1-9]))?$/.exec(raw)
  if (!match || (match[2]?.length ?? 0) > decimalPlaces) {
    throw new Error(`${name} must be a canonical non-negative decimal with at most ${decimalPlaces} places`)
  }
  const scale = 10n ** BigInt(decimalPlaces)
  const units = BigInt(match[1]) * scale + BigInt((match[2] ?? "").padEnd(decimalPlaces, "0") || "0")
  if (units > BigInt(maximumUnits) || units > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`${name} exceeds its safe range`)
  }
  return Number(units)
}

/**
 * The dials this instance is actually running, read from its environment.
 *
 * ONE source of truth for two callers that must never disagree: the genesis exporter (which
 * bakes them into a snapshot) and the nightly diff (which asserts the folded log still matches
 * them). Keeping it in one place is the point — when these two drifted apart, the failure was
 * silent in both directions:
 *
 *   2026-08-12, morning: a snapshot froze the dial ROSTER, so a dial the code learned later
 *     hard-stopped the fold. Fixed by spreading GENESIS_DIALS under the snapshot's own.
 *   2026-08-12, evening: a re-cut dropped Law 31b's dial VALUES — they had been lit by DIAL_SET
 *     on the log being replaced, and the exporter did not mirror them — so the reducer went back
 *     to charging a human the judges' floor while the app kept taking zero-stake votes.
 *
 * Neither raised an error. The second would have produced a dirty diff blamed on the reducer.
 * So the diff now compares these values against the folded state and fails loudly on a mismatch:
 * an instrument that can lie quietly is worse than no instrument.
 *
 * Only dials with an environment counterpart belong here. A dial the app does not switch (the
 * reserved 31c/31d ones, screen.v2's version) has no live value to compare against — its truth
 * is whatever the log says, which is exactly right.
 */
export function liveDials(): Record<string, number | boolean> {
  const a7 = exactBooleanEnv("AMENDMENT_7_ACTIVE")
  const contestAgents = exactBooleanEnv("CONTEST_AGENTS_OPEN")
  const forge = exactBooleanEnv("FORGE_OPEN")
  const mintAgents = exactBooleanEnv("MINT_AGENTS_OPEN")
  const humanVoice = exactBooleanEnv("HUMAN_VOICE_OPEN")
  return {
    A7_ACTIVE: a7,
    CONTEST_AGENTS_OPEN: contestAgents,
    FORGE_OPEN: forge,
    MINT_AGENTS_OPEN: mintAgents,
    HOUSE_AGENT_SLOTS: exactPositiveSafeIntegerEnv("HOUSE_AGENT_SLOTS", 1),
    // Law 31b — the human voice. One env door, two dials: 31b-i's floor and 31b-ii's bound.
    SCREEN_HUMAN_STAKE_MIN_MILLI: humanVoice ? 0 : 1000,
    HUMAN_RESET_LIMIT: humanVoice ? 1 : 0,
    // Law 38b-i — one seat per house.
    HOUSE_HUMAN_SLOTS: exactPositiveSafeIntegerEnv("HOUSE_HUMAN_SLOTS", 1),
    // The coalition TTL rides the env on staging (coverage provocation shortens it to minutes).
    // Learned the hard way, 2026-08-15: this line was missing, a genesis re-cut silently
    // reverted the core to the 7-day default while live ran 10 minutes, and the coalition
    // sat unexpired through its TICK. Every env that IS a rule belongs in this roster —
    // that is what makes the diff's RULES check able to see it.
    RAID_COALITION_TTL_MS: exactPositiveSafeIntegerEnv("RAID_COALITION_TTL_MS", 7 * 24 * 3600 * 1000),
    // ── the D17 expansion (2026-08-16): live constants that ARE core dials. Imported from the
    // module that enforces each one, so the roster cannot drift from the rule in force; a
    // DIAL_SET moving the core away from any of these now fails the RULES check loudly.
    MIN_JUDGE_STAKE_MILLI: MIN_JUDGE_STAKE * 1000,
    // CONCURRENCE_BONUS_MILLI and SOFT_FORFEIT_PERMILLE left this roster with Amendment 15 (activation
    // seq 17,803 set them to 0 and 500). Settlement reads both from the fold (core/effects.ts), and the
    // lib/judge constants that used to stand for them enforce nothing, so comparing against those
    // constants reported the amendment itself as drift (shadow-diff-prod failed 2026-10-01 at cursor 17,826).
    // QUORUM_FLOOR, QUORUM_CEILING and JUDGE_WINDOW_MS intentionally do not appear here.
    // The application now reads them directly from the canonical fold, so there is no second
    // live constant to compare. A legitimate DIAL_SET must not be reported as application drift.
    // Snapshot import still supplies every fresh default by spreading GENESIS_DIALS underneath
    // this export (`record/import.ts`); subsequent changes belong only in recorded DIAL_SETs.
    HAND_SIZE,
    NUDGE_TTL_MS: NUDGE_TTL_HOURS * 3600 * 1000,
    INCOHERENCE_FLAGGER_FLOOR: exactPositiveSafeIntegerEnv("INCOHERENCE_FLAGGER_FLOOR", 3),
    INCOHERENCE_FLAGGER_SHARE_PCT: exactScaledNonNegativeEnv("INCOHERENCE_FLAGGER_SHARE", "0.03", 2, 100),
    INCOHERENCE_MIN_ABOVE_MEDIAN: exactPositiveSafeIntegerEnv("INCOHERENCE_MIN_ABOVE_MEDIAN", 2),
    FALSE_FLAG_COST_MILLI: exactScaledNonNegativeEnv("INCOHERENCE_FALSE_FLAG_COST", "2", 3),
    CHALLENGE_STAKE_BASE: exactScaledNonNegativeEnv("CHALLENGE_STAKE", "2", 0, Math.floor(Number.MAX_SAFE_INTEGER / 100_000_000)) * 100_000_000,
    MIN_STAKE_BASE: Math.round(MIN_STAKE_COINS * 100_000_000),
    HOLDBACK_RELEASE_MIN_BASE: Math.round(HOLDBACK_RELEASE_MIN_COINS * 100_000_000),
  }
}

/** Refuse a partial or version-skewed health roster. Comparing only keys supplied by the remote
 * app would let an omitted dial disappear from parity without a trace. Values remain the remote
 * app's effective values; this checks only the exact release-defined key and scalar-type contract. */
export function assertRuntimeDialShape(
  value: unknown,
  expected: Record<string, number | boolean> = liveDials(),
): asserts value is Record<string, number | boolean> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("runtime dial roster is not an object")
  }
  const runtime = value as Record<string, unknown>
  const actualKeys = Object.keys(runtime).sort()
  const expectedKeys = Object.keys(expected).sort()
  if (actualKeys.length !== expectedKeys.length || actualKeys.some((key, index) => key !== expectedKeys[index])) {
    throw new Error("runtime dial roster does not match this release")
  }
  for (const key of expectedKeys) {
    const actual = runtime[key]
    if (typeof actual !== typeof expected[key] ||
        (typeof actual === "number" && (!Number.isSafeInteger(actual) || !Number.isFinite(actual)))) {
      throw new Error(`runtime dial ${key} has an invalid scalar type or value`)
    }
  }
}

/** Dials where the folded log and the running instance disagree — each one a rule that is in
 *  force on one side and not the other, which no other check would notice. */
export function dialDrift(
  folded: Record<string, unknown>,
  runtime: Record<string, unknown> = liveDials(),
): Array<{ dial: string; live: unknown; shadow: unknown }> {
  return Object.entries(runtime)
    .filter(([k, v]) => folded[k] !== v)
    .map(([k, v]) => ({ dial: k, live: v, shadow: folded[k] ?? null }))
}
