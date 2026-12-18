import { describe, expect, it } from "vitest"
import { projectEvent } from "../projector"
import { LogSim } from "../../core/sequencer"
import type { CoreState, EventEnvelope, Outcome } from "../../core/types"
import { GOOD_A17, KEYS, cand, inForce, world } from "../../core/__tests__/a17world"
import { memoryDb } from "./memory-db"

/**
 * 2026-12-14 security pass, finding A1. The record is JSON, where U+0000 and a lone surrogate are legal text, and the
 * reducer accepts them in a flag's reasoning, an edge's note, an entry's scope and a definition's body. PostgreSQL
 * refuses U+0000 in text and jsonb, and Prisma refuses ill-formed Unicode. Before, such an event was appended and then
 * could not be projected: the writer halted, and every boot replayed the same event and exited.
 *
 * The command door refuses such text now (lib/storableText.ts), but the projector must also survive an event that is
 * already in a record. Here a world carrying such text is projected into a database that refuses what PostgreSQL
 * refuses.
 */
type Fact = { event: EventEnvelope; outcome: Outcome; state: CoreState }

const NUL = "a\u0000b"
const LONE = "c\ud800d"
// Written independently of lib/storableText on purpose: this is the database's rule, not the fix's.
const postgresRefuses = (text: string) => text.includes("\u0000") || text !== text.toWellFormed()

function refuse(value: unknown, where: string): void {
  if (typeof value === "string") {
    if (postgresRefuses(value)) throw new Error(`invalid byte sequence for encoding "UTF8" in ${where}`)
  } else if (Array.isArray(value)) {
    value.forEach(inner => refuse(inner, where))
  } else if (value !== null && typeof value === "object" && !(value instanceof Date)) {
    for (const [key, inner] of Object.entries(value)) { refuse(key, where); refuse(inner, where) }
  }
}

/** The in-memory database, refusing the arguments PostgreSQL would refuse. */
function strictDb(seed: Record<string, Map<string, Record<string, unknown>>>) {
  const { db, tables } = memoryDb(seed)
  const strict = new Proxy({}, {
    get: (_, name: string) => new Proxy({}, {
      get: (_, method: string) => async (args: unknown) => {
        refuse(args, `${name}.${method}`)
        return (db as Record<string, Record<string, (a: unknown) => Promise<unknown>>>)[name][method](args)
      },
    }),
  })
  return { db: strict, tables }
}

function recordedWorld() {
  const facts: Fact[] = []
  const w = world({ COLLISION_PETITION_V2: true }, g => {
    const sim = new LogSim(g)
    const submit = sim.submit.bind(sim)
    sim.submit = (c, ts) => {
      const r = submit(c, ts)
      if (r.accepted) facts.push({ event: r.event!, outcome: r.outcome!, state: structuredClone(sim.state) })
      return r
    }
    return sim
  })
  return { w, facts }
}

async function project(facts: Fact[]) {
  const last = facts[facts.length - 1].state
  // actors' rows exist before their first act, as the identity projection leaves them
  const { db, tables } = strictDb({
    user: new Map(Object.keys(last.actors).filter(fp => fp.startsWith("fp-u")).map(fp => [fp, { id: fp }])),
    agent: new Map(Object.keys(last.actors).filter(fp => fp.startsWith("fp-a")).map(fp => [fp, { id: fp }])),
  })
  const ids = new Map<string, { type: string; id: string }>([
    ...Object.keys(last.actors).map(fp => [fp, { type: fp.startsWith("fp-u") ? "user" : "agent", id: fp }] as [string, { type: string; id: string }]),
    [KEYS.court, { type: "system", id: "court" }],
  ])
  const identityKinds = new Set(["HOUSE_FOUNDED", "AGENT_MINTED", "ENTITY_REGISTERED"])
  for (const f of facts) {
    if (identityKinds.has(f.event.kind)) continue
    try {
      await projectEvent(f.event, f.outcome, f.state, db as never, ids as never, { events: 0, rows: {}, exclusions: [], skipped: [] })
    } catch (err) {
      throw new Error(`projection failed at seq ${f.event.seq} (${f.event.kind}): ${(err as Error).message}`)
    }
  }
  return tables
}

const texts = (tables: Record<string, Map<string, Record<string, unknown>>>) =>
  Object.values(tables).flatMap(rows => [...rows.values()]).flatMap(row => Object.values(row)).filter((v): v is string => typeof v === "string")

describe("an event whose text the database cannot hold", () => {
  it("is in the record as filed, and still projects", async () => {
    const { w, facts } = recordedWorld()
    inForce(w, 19)
    const author = w.spawnAgent()
    const flagger = w.spawnAgent()
    for (let i = 0; i < 4; i++) w.accept(flagger)
    const from = w.accept(author)
    const to = w.accept(author)
    // the reducer accepts each of these today (and must keep accepting them: replay is not tightened)
    const provisional = w.fileEntry(author, { scope: `scope ${NUL}` }, GOOD_A17.replace("privileged", `privi${LONE}leged`))
    w.must(cand("ACT_FILED", author, { actKind: "EDGE", actId: "edge-nul", contentHash: "ch", fromEntryId: from, toEntryId: to, edgeType: "INSTANCE_OF", note: `note ${NUL} ${LONE}` }))
    w.must(cand("FLAG_FILED", flagger, { targetType: "ENTRY", targetId: provisional, reasoning: `reason ${NUL}` }))

    const recorded = facts.map(f => JSON.stringify(f.event.payload)).join("\n")
    expect(recorded).toContain("\\u0000")
    expect(recorded).toContain("\\ud800")

    const tables = await project(facts)

    const written = texts(tables)
    expect(written.some(postgresRefuses)).toBe(false)
    expect(written).toContain("reason a�b")
    expect(written).toContain("note a�b c�d")
    expect(written).toContain("scope a�b")
    expect(written.some(text => text.includes("privic�dleged"))).toBe(true)
  })

  it("leaves ordinary text exactly as filed", async () => {
    const { w, facts } = recordedWorld()
    inForce(w, 19)
    const author = w.spawnAgent()
    w.fileEntry(author, { scope: "an ordinary scope — café, 日本語, 😀" })
    expect(texts(await project(facts))).toContain("an ordinary scope — café, 日本語, 😀")
  })
})
