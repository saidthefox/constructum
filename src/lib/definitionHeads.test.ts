import { describe, expect, it } from "vitest"
import { acceptedDefinitionHead, liveDefinitionFor } from "@/core/definitions"
import type { CoreState } from "@/core/types"
import { indexDefinitionHeads } from "./definitionHeads"

const STATUSES = ["ACCEPTED", "PROVISIONAL", "REJECTED", "SUPERSEDED"] as const

/** Deterministic pseudo-random fold shapes: duplicate versions and seqs, dead carvings, missing
 * versions, and a few acts whose seq cannot be ordered, which make the core helpers' answer
 * depend on their sorted-id walk. */
function foldShape(seed: number, entries: number, definitions: number): CoreState {
  let x = seed
  const next = (n: number) => { x = (x * 1103515245 + 12345) % 2147483648; return x % n }
  const acts: Record<string, unknown> = {}
  for (let e = 0; e < entries; e++) {
    acts[`e${e}`] = { id: `e${e}`, kind: "ENTRY", status: "ACCEPTED", authorFp: "a", filedSeq: e, contentHash: "h" }
  }
  for (let d = 0; d < definitions; d++) {
    const id = `d${next(1_000_000).toString(36)}-${d}`
    const unordered = next(40) === 0
    acts[id] = {
      id, kind: "DEFINITION", status: STATUSES[next(STATUSES.length)], authorFp: "a", contentHash: "h",
      entryId: `e${next(entries)}`,
      filedSeq: unordered ? undefined : next(entries * 2),
      ...(next(5) === 0 ? {} : { version: next(4) }),
    }
  }
  return { acts } as unknown as CoreState
}

describe("indexDefinitionHeads", () => {
  it("gives exactly the core helpers' accepted head and live definition for every entry", () => {
    for (const seed of [1, 7, 42, 2026]) {
      const state = foldShape(seed, 40, 400)
      const heads = indexDefinitionHeads(state)
      for (let e = 0; e < 41; e++) {
        const entryId = `e${e}`
        expect(heads.acceptedHead(entryId)?.id ?? null, `seed ${seed} ${entryId} accepted`)
          .toBe(acceptedDefinitionHead(state, entryId)?.id ?? null)
        expect(heads.live(entryId)?.id ?? null, `seed ${seed} ${entryId} live`)
          .toBe(liveDefinitionFor(state, entryId)?.id ?? null)
      }
    }
  })

  it("answers a production-sized catalogue in one pass", () => {
    // Production at seq ~12,000: ~3,300 entries, ~3,400 definitions, ~20,000 acts in all. Asking
    // the core helpers once per entry took about 40 s in the live app.
    const state = foldShape(9, 3_300, 3_400)
    for (let i = 0; i < 13_000; i++) {
      (state.acts as Record<string, unknown>)[`x${i}`] = { id: `x${i}`, kind: "EDGE", status: "ACCEPTED", authorFp: "a", filedSeq: i, contentHash: "h" }
    }
    const started = performance.now()
    const heads = indexDefinitionHeads(state)
    let found = 0
    for (let e = 0; e < 3_300; e++) if (heads.acceptedHead(`e${e}`) ?? heads.live(`e${e}`)) found++
    expect(performance.now() - started).toBeLessThan(2_000)
    expect(found).toBeGreaterThan(0)
  })
})
