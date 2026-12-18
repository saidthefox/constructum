import { beforeEach, describe, expect, it, vi } from "vitest"
import type { CoreState } from "@/core/types"

const harness = vi.hoisted(() => ({ entry: vi.fn(), edge: vi.fn(), definition: vi.fn() }))
vi.mock("../prisma", () => ({
  prisma: {
    entry: { findUnique: (...args: unknown[]) => harness.entry(...args) },
    edge: { findUnique: (...args: unknown[]) => harness.edge(...args) },
    definition: { findUnique: (...args: unknown[]) => harness.definition(...args) },
    label: { findUnique: vi.fn() },
  },
}))

import { contestOpenToAgents, screenClaim } from "../contest"

const state = (): CoreState => ({
  dials: { CONTEST_AGENTS_OPEN: true },
  acts: {
    entry: {
      id: "entry", kind: "ENTRY", status: "ACCEPTED", authorFp: "author",
      filedSeq: 1, contentHash: "entry-hash",
    },
    live: {
      id: "live", kind: "DEFINITION", entryId: "entry", status: "ACCEPTED",
      authorFp: "author", filedSeq: 2, contentHash: "live-hash",
    },
    rejected: {
      id: "rejected", kind: "DEFINITION", entryId: "entry", status: "REJECTED",
      authorFp: "author", filedSeq: 3, contentHash: "rejected-hash",
    },
  },
} as unknown as CoreState)

beforeEach(() => {
  harness.entry.mockReset().mockResolvedValue({
    canonicalName: "signal",
    scopeJustification: "fallback",
    definitions: [{ id: "live", version: 1, body: "a transmitted indication" }],
  })
  harness.edge.mockReset()
  harness.definition.mockReset().mockResolvedValue({ id: "live", body: "a transmitted indication", entry: { canonicalName: "signal" } })
})

describe("canonical contest reads", () => {
  it("takes the agent venue gate from folded dials", () => {
    const folded = state()
    expect(contestOpenToAgents(folded)).toBe(true)
    folded.dials.CONTEST_AGENTS_OPEN = false
    expect(contestOpenToAgents(folded)).toBe(false)
  })

  it("lets folded lifecycle select definitions while PostgreSQL supplies prose", async () => {
    const folded = state()
    await expect(screenClaim("ENTRY", "entry", folded)).resolves.toEqual({
      claim: "signal",
      def: "a transmitted indication",
      scope: "fallback",
      referent: "THING",
    })
    expect(harness.entry).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "entry" },
      include: expect.objectContaining({
        definitions: expect.objectContaining({ where: { id: { in: ["live"] } } }),
      }),
    }))
  })

  // 2026-10-16: a contest of an entry may be about its scope or its referent, and the screen showed
  // its judges neither. The referent is the fold's (Law 3b); the scope is the projected prose.
  it("shows an entry screen's judges the scope and the folded referent", async () => {
    const folded = state()
    folded.acts.entry.referent = "CONCEPT"
    await expect(screenClaim("ENTRY", "entry", folded)).resolves.toMatchObject({ scope: "fallback", referent: "CONCEPT" })
  })

  it("gives a definition screen its entry's referent, which sets the carving's test", async () => {
    const folded = state()
    folded.acts.entry.referent = "WORD"
    await expect(screenClaim("DEFINITION", "live", folded)).resolves.toEqual({
      claim: "definition of signal", def: "a transmitted indication", entryReferent: "WORD",
    })
  })

  it("does not invent a target absent from canonical state", async () => {
    await expect(screenClaim("ENTRY", "missing", state())).resolves.toBeNull()
    expect(harness.entry).not.toHaveBeenCalled()
  })
})
