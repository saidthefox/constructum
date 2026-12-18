import { describe, expect, it } from "vitest"
import { validateReplacementSpec } from "../replace"

describe("validateReplacementSpec", () => {
  it("accepts the supported replacement command shapes", () => {
    expect(validateReplacementSpec("ENTRY", { existingEntryId: "entry-2" })).toBeNull()
    expect(validateReplacementSpec("ENTRY", {
      canonicalName: "successor", scopeJustification: "scope", definitionBody: "definition",
    })).toBeNull()
    expect(validateReplacementSpec("DEFINITION", { body: "better definition" })).toBeNull()
    expect(validateReplacementSpec("EDGE", {
      fromEntryId: "a", toEntryId: "b", edgeType: "DEPENDS_ON",
    })).toBeNull()
  })

  it("rejects malformed, self-loop, facet, and unknown replacements", () => {
    expect(validateReplacementSpec("ENTRY", null)).toContain("requires a replacementSpec")
    expect(validateReplacementSpec("EDGE", {
      fromEntryId: "a", toEntryId: "a", edgeType: "DEPENDS_ON",
    })).toContain("self-loop")
    expect(validateReplacementSpec("FACET", { name: "lens" })).toContain("deleted")
    expect(validateReplacementSpec("HOUSE", {})).toContain("unsupported")
  })
})
