import { describe, expect, it } from "vitest"
import { normalizeLabel } from "../labels"

describe("normalizeLabel", () => {
  it("uses the protocol's case-, spacing-, punctuation-, and diacritic-blind normalizer", () => {
    for (const value of ["Macbook Air", "macbook air", "macbook-air", "MACBOOK_AIR"]) {
      expect(normalizeLabel(value)).toBe("macbookair")
    }
    expect(normalizeLabel("café")).toBe(normalizeLabel("cafe"))
  })
})
