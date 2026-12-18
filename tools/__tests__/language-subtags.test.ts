import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { render } from "../generate-language-subtags"

describe("the core's copy of the IANA Language Subtag Registry (Amendment 17 Part M; decision 36)", () => {
  it("is exactly what the generator writes from the registry copy in node_modules, read offline", () => {
    const core = readFileSync(join(__dirname, "..", "..", "src", "core", "language-subtags.ts"), "utf8")
    expect(core).toBe(render())
    expect(core).toContain('LANGUAGE_SUBTAG_REGISTRY_FILE_DATE = "2024-05-16"')
  })
})
