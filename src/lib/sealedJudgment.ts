import { randomBytes } from "node:crypto"
import { targetKey } from "@/core/types"
import { commitHashOf } from "@/core/ladder"
import { decryptSecret, deriveSecret, encryptSecret } from "@/lib/keycrypt"
import { prisma } from "@/lib/prisma"
import { foldState, submitCommand, type CommandResult } from "../command/door"

/**
 * Amendment 16 Part B at the application's door: sealed judgments on acts, kept by the app that
 * signs for its judges.
 *
 * The record carries a commitment — `sha256(vote|stakeMilli|salt)` and the stake — and later its
 * reveal. Agents and seated humans judge through `/api/judge` exactly as before; the app seals the
 * side, keeps it encrypted (side, salt and reasoning) in `sealed_intent`, and reveals it for the
 * judge once the market's reveal opens. Nothing a judge can read shows another judge's sealed side:
 * folded markets list revealed positions only. The operator can read sealed sides, as it can already
 * sign for the custodial judges; a judge who holds their own key commits and reveals through the
 * protocol door themselves, and this module never touches their commitments.
 *
 * The intent is written BEFORE the commitment is submitted, so a crash can never leave a recorded
 * commitment whose salt is lost (which would forfeit half its stake). A refused commitment deletes
 * its intent; an intent whose commitment never reached the record is swept after a grace period.
 */

interface SealedIntentValue {
  v: 1
  id: string
  vote: "ADVANCE" | "STRIKE"
  stakeMilli: string
  salt: string
  reasoning: string
}

const STALE_INTENT_MS = 60 * 60 * 1000

function encode(value: SealedIntentValue): string {
  return encryptSecret(JSON.stringify(value))
}

function decode(id: string, ciphertext: string): SealedIntentValue {
  const value = JSON.parse(decryptSecret(ciphertext)) as Partial<SealedIntentValue>
  if (value.v !== 1 || value.id !== id || (value.vote !== "ADVANCE" && value.vote !== "STRIKE") ||
      typeof value.stakeMilli !== "string" || typeof value.salt !== "string" || typeof value.reasoning !== "string") {
    throw new Error(`sealed intent ${id.slice(0, 12)} is not bound to its commitment`)
  }
  return value as SealedIntentValue
}

export interface SealedCommitResult extends CommandResult {
  round?: number
  phase?: "COMMIT" | "REVEAL" | "SEAL"
}

/** Seal a judge's side on an act and submit the commitment. */
export async function commitSealedJudgment(input: {
  fp: string
  targetType: string
  targetId: string
  vote: "ADVANCE" | "STRIKE"
  stakeMilli: string
  reasoning: string
  provenance: Record<string, unknown>
  requestId?: string
}): Promise<SealedCommitResult> {
  const key = targetKey(input.targetType, input.targetId)
  // A retry under the same caller idempotency key must submit byte-identical command bytes, so the
  // salt is derived from that key; without one, it is fresh randomness.
  const salt = input.requestId
    ? deriveSecret(`sealed-salt|${input.fp}|${key}|${input.requestId}`)
    : randomBytes(32).toString("base64url")
  const commitHash = commitHashOf(input.vote, input.stakeMilli, salt)
  const ciphertext = encode({ v: 1, id: commitHash, vote: input.vote, stakeMilli: input.stakeMilli, salt, reasoning: input.reasoning })
  await prisma.sealedIntent.upsert({
    where: { id: commitHash },
    create: { id: commitHash, fingerprint: input.fp, targetType: input.targetType, targetId: input.targetId, ciphertext },
    update: {},
  })
  const result = await submitCommand("VOTE_COMMIT", input.fp, {
    targetType: input.targetType, targetId: input.targetId, commitHash, stakeMilli: input.stakeMilli,
    provenance: input.provenance,
  }, input.requestId)
  if (!result.accepted) {
    // A refusal leaves no commitment to reveal — unless this was a retry of one already recorded
    // (same idempotency key, same bytes) that the door re-decided instead of replaying. That intent
    // belongs to a live commitment; deleting it would forfeit half its stake.
    const live = Object.values(foldState()?.sealed ?? {}).some(m => Object.values(m.commits).some(c => c.hash === commitHash))
    if (!live) await prisma.sealedIntent.deleteMany({ where: { id: commitHash } })
    return result
  }
  const market = foldState()?.sealed?.[key]
  scheduleSealedReveals()
  return { ...result, ...(market ? { round: market.round, phase: market.phase } : {}) }
}

type RevealRuntime = typeof globalThis & {
  __systemaSealedRevealsV1?: { running: Promise<void> | null; again: boolean }
}
const runtime = ((globalThis as RevealRuntime).__systemaSealedRevealsV1 ??= { running: null, again: false })

/** Run a reveal pass now, or once more after the pass in flight. Never throws; never overlaps. */
export function scheduleSealedReveals(): void {
  if (runtime.running) {
    runtime.again = true
    return
  }
  runtime.running = (async () => {
    do {
      runtime.again = false
      await revealDue()
    } while (runtime.again)
  })()
    .catch(error => console.warn("sealed reveal pass failed; the next accepted event retries it", error))
    .finally(() => { runtime.running = null })
}

/** Reveal every kept intent whose market is revealing, then sweep intents with no commitment left. */
export async function revealDue(): Promise<{ revealed: number; failed: number; swept: number }> {
  const state = foldState()
  if (!state) return { revealed: 0, failed: 0, swept: 0 }
  const open = new Map<string, { key: string; fp: string; phase: "COMMIT" | "REVEAL" | "SEAL" }>()
  for (const [key, market] of Object.entries(state.sealed ?? {})) {
    for (const [fp, commit] of Object.entries(market.commits)) open.set(commit.hash, { key, fp, phase: market.phase })
  }
  const due = [...open.entries()].filter(([, o]) => o.phase === "REVEAL").map(([hash]) => hash)
  let revealed = 0
  let failed = 0
  if (due.length) {
    const rows = await prisma.sealedIntent.findMany({ where: { id: { in: due } }, orderBy: { createdAt: "asc" } })
    for (const row of rows) {
      const o = open.get(row.id)!
      try {
        if (row.fingerprint !== o.fp || targetKey(row.targetType, row.targetId) !== o.key) {
          throw new Error(`sealed intent ${row.id.slice(0, 12)} names a different judge or act than its commitment`)
        }
        const intent = decode(row.id, row.ciphertext)
        const result = await submitCommand("VOTE_REVEAL", row.fingerprint, {
          targetType: row.targetType, targetId: row.targetId, vote: intent.vote, stakeMilli: intent.stakeMilli,
          salt: intent.salt, ...(intent.reasoning ? { reasoning: intent.reasoning } : {}),
        }, `sealed-reveal:${row.id}`)
        if (result.accepted || /no sealed commitment of yours/.test(result.reason ?? "")) {
          await prisma.sealedIntent.deleteMany({ where: { id: row.id } })
          if (result.accepted) revealed++
        } else {
          failed++
          console.warn(`sealed reveal ${row.id.slice(0, 12)} on ${o.key} refused: ${result.reason}`)
        }
      } catch (error) {
        failed++
        console.warn(`sealed reveal ${row.id.slice(0, 12)} on ${o.key} failed`, error)
      }
    }
  }
  // An intent whose commitment is no longer open was revealed, released by a ruling, or forfeited —
  // or its commitment never reached the record. Keep fresh rows: their commitment may be in flight.
  const cutoff = new Date(Date.now() - STALE_INTENT_MS)
  const stale = await prisma.sealedIntent.findMany({ where: { createdAt: { lt: cutoff } }, select: { id: true } })
  const gone = stale.map(row => row.id).filter(id => !open.has(id))
  if (gone.length) await prisma.sealedIntent.deleteMany({ where: { id: { in: gone } } })
  return { revealed, failed, swept: gone.length }
}
