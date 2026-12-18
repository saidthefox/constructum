import { describe, it, expect } from "vitest"
import { LIMITS, tooLong, firstTooLong, boundProvenance } from "../limits"

describe("field bounds", () => {
  it("passes what fits and names what does not", () => {
    expect(tooLong("note", "x".repeat(10), 10)).toBeNull()
    const err = tooLong("note", "x".repeat(11), 10)
    expect(err).toContain("note")
    expect(err).toContain("11")
    expect(err).toContain("10")
  })

  it("ignores non-strings rather than inventing a failure", () => {
    // A missing optional field is not an over-long one — type validation is the route's job.
    expect(tooLong("note", undefined, 10)).toBeNull()
    expect(tooLong("note", null, 10)).toBeNull()
    expect(tooLong("note", 12345, 10)).toBeNull()
  })

  it("reports the FIRST failure, so a caller fixes one thing at a time", () => {
    expect(firstTooLong([["a", "ok", 10], ["b", "x".repeat(50), 10], ["c", "x".repeat(99), 10]]))
      .toContain("b")
    expect(firstTooLong([["a", "ok", 10], ["b", "ok", 10]])).toBeNull()
  })
})

describe("limits are above what the record actually holds", () => {
  // Measured on prod 2026-08-07. A cap below the live maximum would refuse a re-file of something
  // already accepted, which is the one way this change could break the record rather than guard it.
  const OBSERVED_MAX = {
    ENTRY_NAME: 42,
    SCOPE: 1250,
    DEFINITION_BODY: 1479,
    EDGE_NOTE: 827,
    REASONING: 1509,
  } as const

  for (const [key, observed] of Object.entries(OBSERVED_MAX)) {
    it(`${key} (${LIMITS[key as keyof typeof OBSERVED_MAX]}) clears the live maximum (${observed})`, () => {
      expect(LIMITS[key as keyof typeof OBSERVED_MAX]).toBeGreaterThan(observed)
    })
  }

  it("keeps the two name doors in step", () => {
    // ensureCanonicalLabel turns every entry's canonicalName into a CANONICAL Label, so a name
    // legal at /api/entries and refused at /api/labels would be an incoherence in the names layer.
    expect(LIMITS.ENTRY_NAME).toBe(LIMITS.LABEL_TEXT)
  })
})

describe("provenance bounds", () => {
  it("clips the long fields and leaves the rest alone", () => {
    const out = boundProvenance({
      reasoningTrace: "r".repeat(LIMITS.PROVENANCE_TRACE + 500),
      note: "n".repeat(LIMITS.PROVENANCE_NOTE + 500),
      modelFamily: "claude",
      somethingElse: { nested: true },
    })!
    expect((out.reasoningTrace as string).length).toBe(LIMITS.PROVENANCE_TRACE)
    expect((out.note as string).length).toBe(LIMITS.PROVENANCE_NOTE)
    expect(out.modelFamily).toBe("claude")
    expect(out.somethingElse).toEqual({ nested: true })
  })

  it("bounds sourcesConsulted in both directions — count and length", () => {
    const out = boundProvenance({
      sourcesConsulted: Array.from({ length: LIMITS.SOURCES_MAX + 40 }, () => "s".repeat(LIMITS.SOURCE_LENGTH + 100)),
    })!
    const sources = out.sourcesConsulted as string[]
    expect(sources.length).toBe(LIMITS.SOURCES_MAX)
    expect(new Set(sources.map(s => s.length))).toEqual(new Set([LIMITS.SOURCE_LENGTH]))
  })

  it("drops non-string entries from sourcesConsulted", () => {
    const out = boundProvenance({ sourcesConsulted: ["a", 42, null, { x: 1 }, "b"] })!
    expect(out.sourcesConsulted).toEqual(["a", "b"])
  })

  it("never mutates the caller's object", () => {
    const original = { reasoningTrace: "r".repeat(LIMITS.PROVENANCE_TRACE + 100) }
    const before = original.reasoningTrace.length
    boundProvenance(original)
    expect(original.reasoningTrace.length).toBe(before)
  })

  it("passes undefined through", () => {
    expect(boundProvenance(undefined)).toBeUndefined()
  })
})
