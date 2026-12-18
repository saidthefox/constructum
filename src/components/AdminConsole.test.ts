import { describe, expect, it } from "vitest"
import { parseForgeReceiptHashes } from "./AdminConsole"

describe("Forge receipt batch input", () => {
  it("normalizes and deduplicates transaction hashes", () => {
    const first = `0x${"a".repeat(64)}`
    const secondUpper = `0X${"B".repeat(64)}`
    expect(parseForgeReceiptHashes(`${first}\n${secondUpper}, ${first}`)).toEqual({
      hashes: [first, `0x${"b".repeat(64)}`],
      invalid: [],
    })
  })

  it("keeps malformed items out of the submission batch", () => {
    const valid = `0x${"c".repeat(64)}`
    expect(parseForgeReceiptHashes(`${valid}\n0x1234`)).toEqual({
      hashes: [valid],
      invalid: ["0x1234"],
    })
  })
})
