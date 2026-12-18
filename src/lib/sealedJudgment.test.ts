import { beforeEach, describe, expect, it, vi } from "vitest"
import { LogSim } from "@/core/sequencer"
import { checkInvariants } from "@/core/invariants"
import type { Candidate } from "@/core/types"

/**
 * Amendment 16 Part B at the app's door, end to end against the real reducer: the judge route's
 * request seals a side, the record carries only the commitment, and the app reveals the kept side
 * once the market's reveal opens.
 */

const T0 = "2027-03-01T00:00:00.000Z"
const KEYS = { court: "fp-court", governance: "fp-gov", sequencer: "fp-seq" }

const harness = vi.hoisted(() => ({
  sim: null as unknown as LogSim,
  now: 0,
  rows: new Map<string, { id: string; fingerprint: string; targetType: string; targetId: string; ciphertext: string; createdAt: Date }>(),
  submitted: [] as { kind: string; fp: string; payload: Record<string, unknown>; id?: string }[],
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    sealedIntent: {
      upsert: async ({ where, create }: { where: { id: string }; create: Record<string, string> }) => {
        if (!harness.rows.has(where.id)) harness.rows.set(where.id, { ...create, createdAt: new Date() } as never)
        return harness.rows.get(where.id)
      },
      deleteMany: async ({ where }: { where: { id: string | { in: string[] } } }) => {
        const ids = typeof where.id === "string" ? [where.id] : where.id.in
        let count = 0
        for (const id of ids) if (harness.rows.delete(id)) count++
        return { count }
      },
      findMany: async ({ where }: { where: { id?: { in: string[] }; createdAt?: { lt: Date } } }) =>
        [...harness.rows.values()].filter(row =>
          (!where.id || where.id.in.includes(row.id)) && (!where.createdAt || row.createdAt < where.createdAt.lt)),
    },
  },
}))

vi.mock("../command/door", () => ({
  foldState: () => harness.sim.state,
  submitCommand: async (kind: string, fp: string, payload: Record<string, unknown>, id?: string) => {
    harness.submitted.push({ kind, fp, payload, id })
    harness.now += 60_000
    const r = harness.sim.submit({ kind, v: 1, actor: fp, payload, sig: "test" } as Candidate, new Date(harness.now).toISOString())
    if (r.accepted) expect(checkInvariants(harness.sim.state), kind).toEqual([])
    return { accepted: r.accepted, reason: r.reason, seq: r.event?.seq, notes: r.outcome?.notes ?? [] }
  },
}))

import { commitSealedJudgment, revealDue } from "./sealedJudgment"
import { decryptSecret } from "./keycrypt"

const must = (kind: string, actor: string, payload: Record<string, unknown>) => {
  harness.now += 60_000
  const r = harness.sim.submit({ kind, v: 1, actor, payload, sig: "test" } as Candidate, new Date(harness.now).toISOString())
  expect(r.accepted, `${kind}: ${r.reason}`).toBe(true)
  return r
}

/** a world under Amendment 16 with a provisional entry and three judges holding 4 reputation each */
function world() {
  harness.sim = new LogSim({ ts: T0, keys: KEYS, dials: { A7_ACTIVE: false, CONTEST_AGENTS_OPEN: true, HUMAN_RESET_LIMIT: 1 } })
  harness.now = Date.parse(T0)
  harness.rows.clear()
  harness.submitted.length = 0
  must("AMENDMENT_RATIFIED", KEYS.governance, {
    id: "amendment-16", docHash: "d".repeat(64), activationSeq: harness.sim.state.seq + 2,
    dials: { AMENDMENT_16_VERSION: 1, ATTESTATIONS_PER_DAY: 24 },
  })
  harness.now += 60_000
  harness.sim.tick(new Date(harness.now).toISOString())
  let n = 0
  const agent = () => {
    n++
    must("HOUSE_FOUNDED", `fp-h${n}`, { houseId: `h${n}`, label: `house-${n}`, credentialHash: `cred-${n}`, credentialKind: "uniqueness", publicKey: "pk" })
    must("AGENT_MINTED", `fp-a${n}`, { agentId: `a${n}`, houseId: `h${n}`, label: `agent-${n}`, modelFamily: "test", publicKey: "pk" })
    return `fp-a${n}`
  }
  let acts = 0
  const entry = (author: string) => {
    acts++
    must("ACT_FILED", author, { actKind: "ENTRY", actId: `act-${acts}`, contentHash: "ch", name: `construct-${acts}`, scope: "s" })
    return `act-${acts}`
  }
  const author = agent()
  const judges = [agent(), agent(), agent()]
  for (const j of judges) for (let i = 0; i < 2; i++) must("COURT_RULING", KEYS.court, { targetId: entry(j), ruling: "ACCEPTED" })
  return { author, judges, target: entry(author) }
}

const judge = (fp: string, targetId: string, vote: "ADVANCE" | "STRIKE", reasoning = "", requestId?: string) =>
  commitSealedJudgment({ fp, targetType: "ENTRY", targetId, vote, stakeMilli: "1000", reasoning, provenance: { contributorType: "agent" }, requestId })

describe("sealed judgments at the app's door (Amendment 16, Part B)", () => {
  beforeEach(() => {
    process.env.CHAINKEY_MASTER_KEY = "ab".repeat(32)
  })

  it("seals the side, keeps it encrypted, and reveals it for the judge once the reveal opens", async () => {
    const { judges: [a, b, c], target } = world()
    const first = await judge(a, target, "ADVANCE", "it carves")
    expect(first).toMatchObject({ accepted: true, round: 1, phase: "COMMIT" })
    const commit = harness.submitted[0]
    expect(commit.kind).toBe("VOTE_COMMIT")
    expect(commit.payload).not.toHaveProperty("vote")
    expect(commit.payload).not.toHaveProperty("reasoning")
    const row = harness.rows.get(commit.payload.commitHash as string)!
    expect(row.ciphertext).not.toContain("ADVANCE")
    expect(JSON.parse(decryptSecret(row.ciphertext))).toMatchObject({ vote: "ADVANCE", reasoning: "it carves" })

    expect(await revealDue()).toEqual({ revealed: 0, failed: 0, swept: 0 }) // still committing: nothing to reveal
    await judge(b, target, "ADVANCE")
    expect(await judge(c, target, "STRIKE")).toMatchObject({ accepted: true, phase: "REVEAL" })
    expect(await revealDue()).toMatchObject({ revealed: 3, failed: 0 })
    const reveals = harness.submitted.filter(s => s.kind === "VOTE_REVEAL")
    expect(reveals.map(r => r.payload.vote)).toEqual(["ADVANCE", "ADVANCE", "STRIKE"])
    expect(reveals[0].payload.reasoning).toBe("it carves")
    expect(reveals[0].id).toBe(`sealed-reveal:${commit.payload.commitHash}`)
    expect(harness.sim.state.acts[target].status).toBe("ACCEPTED")
    expect(harness.rows.size).toBe(0)
  })

  it("a refused commitment keeps no intent, and a retry under one idempotency key seals the same bytes", async () => {
    const { author, judges: [a], target } = world()
    expect((await judge(author, target, "ADVANCE")).reason).toBe("you cannot judge your own act (Law 15)")
    expect(harness.rows.size).toBe(0)
    await judge(a, target, "STRIKE", "", "key-1")
    const retry = await judge(a, target, "STRIKE", "", "key-1")
    const [one, two] = harness.submitted.filter(s => s.kind === "VOTE_COMMIT" && s.fp === a)
    expect(two.payload.commitHash).toBe(one.payload.commitHash)
    // The production door replays an accepted retry; this in-memory sequencer re-decides it instead, which
    // is the case to guard: the refusal must not delete the intent of the commitment that is on the record.
    expect(retry.reason).toContain("already committed")
    expect(harness.rows.has(one.payload.commitHash as string)).toBe(true)
  })

  it("an intent whose commitment is gone is swept after its grace period; a fresh one is kept", async () => {
    const { judges: [a], target } = world()
    await judge(a, target, "ADVANCE")
    harness.rows.set("f".repeat(64), {
      id: "f".repeat(64), fingerprint: a, targetType: "ENTRY", targetId: target, ciphertext: "x",
      createdAt: new Date(Date.now() - 2 * 3600 * 1000),
    })
    harness.rows.set("e".repeat(64), {
      id: "e".repeat(64), fingerprint: a, targetType: "ENTRY", targetId: target, ciphertext: "x", createdAt: new Date(),
    })
    const live = [...harness.rows.keys()][0]
    harness.rows.get(live)!.createdAt = new Date(Date.now() - 2 * 3600 * 1000) // old, but its commitment is open
    expect(await revealDue()).toMatchObject({ swept: 1 })
    expect([...harness.rows.keys()].sort()).toEqual([live, "e".repeat(64)].sort())
  })
})
