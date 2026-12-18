import { NextRequest } from "next/server"
import { describe, expect, it } from "vitest"
import { RETIRED_DOORS, proxy } from "./proxy"

const request = (path: string, method = "POST") => new NextRequest(`http://systema.test${path}`, { method })

describe("retired doors", () => {
  it("answer 410 with their reason from the one table, for every method", async () => {
    for (const [path, message] of Object.entries(RETIRED_DOORS)) {
      for (const method of ["POST", "GET", "PATCH"]) {
        const response = proxy(request(path, method))
        expect(response.status, `${method} ${path}`).toBe(410)
        expect(response.headers.get("access-control-allow-origin")).toBe("*")
        await expect(response.json()).resolves.toEqual({ error: message })
      }
    }
  })

  it("still answer a CORS preflight so a browser client sees the refusal", () => {
    const response = proxy(request("/api/house/bind", "OPTIONS"))
    expect(response.status).toBe(204)
    expect(response.headers.get("access-control-allow-methods")).toBe("POST,OPTIONS")
  })

  it("cannot submit an arbitrary command or impersonate an actor", async () => {
    const response = proxy(request("/api/admin/shadow-submit"))
    expect(response.status).toBe(410)
    await expect(response.json()).resolves.toEqual({
      error: "retired — generic actor/kind command injection is not a canonical repair surface",
    })
  })

  it("leave every live door alone", () => {
    for (const path of ["/api/orient", "/api/judge", "/api/admin/promote", "/api/house/found", "/api/votes-review"]) {
      const response = proxy(request(path, "GET"))
      expect(response.status, path).toBe(200)
      expect(response.headers.get("x-middleware-next")).toBe("1")
    }
  })
})
