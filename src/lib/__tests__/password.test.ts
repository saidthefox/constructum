import { describe, it, expect } from "vitest"
import { hash, compare } from "../password"

describe("the scrypt shim — login must fail closed, never crash", () => {
  it("round-trips a real password", async () => {
    const stored = await hash("correct horse")
    expect(await compare("correct horse", stored)).toBe(true)
    expect(await compare("wrong horse", stored)).toBe(false)
  })

  it("a malformed stored hash is a failed login (false), not a thrown 500", async () => {
    for (const bad of ["", "no-colon", "salt:", ":hash", "salt:nothex!", "salt:abcd", "a:b:c"]) {
      await expect(compare("anything", bad)).resolves.toBe(false)
    }
  })
})
