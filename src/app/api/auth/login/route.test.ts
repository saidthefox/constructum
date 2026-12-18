import { NextRequest } from "next/server"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { hash } from "@/lib/password"
import { OVERALL, PER_ACCOUNT, resetLoginThrottle } from "@/lib/loginThrottle"

const h = vi.hoisted(() => ({
  users: new Map<string, { id: string; email: string; hashedPassword: string | null; role: string; displayName: string; repRaw: number }>(),
  lookups: 0,
}))
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: async ({ where }: { where: { email: string } }) => { h.lookups++; return h.users.get(where.email) ?? null } } },
}))
vi.mock("@/lib/auth", () => ({ signUserToken: async () => "token" }))
vi.mock("@/lib/password", async importOriginal => {
  const real = await importOriginal<typeof import("@/lib/password")>()
  return { ...real, compare: vi.fn(real.compare) }
})

import { compare } from "@/lib/password"
import { POST } from "./route"

const login = (email: unknown, password: unknown) =>
  POST(new NextRequest("http://systema.test/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }))

beforeAll(async () => {
  h.users.set("keeper@example.test", {
    id: "u1", email: "keeper@example.test", hashedPassword: await hash("right horse battery"),
    role: "ADMIN", displayName: "Keeper", repRaw: 0,
  })
  h.users.set("legacy@example.test", {
    id: "u2", email: "legacy@example.test", hashedPassword: null, role: "USER", displayName: "Legacy", repRaw: 0,
  })
})
beforeEach(() => {
  resetLoginThrottle()
  vi.mocked(compare).mockClear()
})

describe("POST /api/auth/login", () => {
  it("signs in with the right password", async () => {
    const response = await login("keeper@example.test", "right horse battery")
    expect(response.status).toBe(200)
  })

  it("runs one scrypt comparison for every refusal, known email or not", async () => {
    for (const [email, password] of [
      ["keeper@example.test", "wrong"],
      ["nobody@example.test", "wrong"],
      ["legacy@example.test", "anything"],
    ]) {
      vi.mocked(compare).mockClear()
      expect((await login(email, password)).status).toBe(401)
      expect(compare).toHaveBeenCalledTimes(1)
    }
  })

  it("refuses an account after repeated failures, even with the right password, and says when to retry", async () => {
    for (let i = 0; i < PER_ACCOUNT; i++) expect((await login("keeper@example.test", `guess ${i}`)).status).toBe(401)
    const refused = await login("keeper@example.test", "right horse battery")
    expect(refused.status).toBe(429)
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0)
    expect((await login("other@example.test", "x")).status).toBe(401)
  })

  it("does not hold an account's failures against it after a successful sign-in", async () => {
    for (let i = 0; i < PER_ACCOUNT - 1; i++) await login("keeper@example.test", `guess ${i}`)
    expect((await login("keeper@example.test", "right horse battery")).status).toBe(200)
    for (let i = 0; i < PER_ACCOUNT - 1; i++) expect((await login("keeper@example.test", `again ${i}`)).status).toBe(401)
  })

  it("bounds a spray across many emails", async () => {
    for (let i = 0; i < OVERALL; i++) await login(`spray${i}@example.test`, "x")
    expect((await login("keeper@example.test", "right horse battery")).status).toBe(429)
  }, 60_000)

  it("treats a malformed body as a failed sign-in, not a crash", async () => {
    expect((await login({ $ne: null }, "x")).status).toBe(401)
    expect((await login("keeper@example.test", 12345)).status).toBe(401)
  })
})
