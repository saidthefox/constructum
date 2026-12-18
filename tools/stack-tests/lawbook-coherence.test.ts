import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { requiredStackDirectory, requiredStackFile } from "./paths"

/**
 * A lawbook may describe a dormant mechanism, but it may not claim a law is in force while
 * omitting the law itself. Law 35 disappeared this way during an otherwise legitimate working-book
 * conformance edit: the staging colophon still named it as ratified, the reducer still implemented
 * it, and GET /api/laws silently stopped teaching it.
 *
 * The lawbook is a runtime mount outside this repository, so this invariant belongs to the
 * explicit fail-closed stack suite rather than portable application tests.
 */
const LAWBOOK = requiredStackDirectory("SYSTEMA_LAWBOOK_DIR")
const prodPath = requiredStackFile(LAWBOOK, "LAWS.md", "production lawbook")
const stagingPath = requiredStackFile(LAWBOOK, "LAWS-staging.md", "staging lawbook")

describe("runtime lawbook coherence", () => {
  it("keeps the archived staging Forge text and serves production's ratified Forge revision", () => {
    const production = readFileSync(prodPath, "utf8")
    const staging = readFileSync(stagingPath, "utf8")

    // The retired staging realm keeps the text that governed its pilot.
    expect(staging).toContain("Law 35 (the forge) remains in force in staging only")
    expect(staging).toContain("**Law 35 — The Forge, the one-way valve (staging ratification 2026-07-23).**")
    for (const clause of ["35a — The smelt", "35b — The story is the substance", "35c — The dross",
      "35d — The kingdom's blindness", "35e — What may not be smelted", "35f — The melt, deferred"]) {
      expect(staging, `staging claims Law 35 is in force but omits ${clause}`).toContain(clause)
    }

    // Production ratified its own Forge revision on 2026-09-15 (keeper approval of review copy 5).
    expect(production).toContain(
      "**Law 35 — The Forge, the one-way valve (staging pilot ratified 2026-07-23; production revision ratified 2026-09-15).**")
    for (const clause of ["35a — The smelt", "35b — The story is the substance", "35c — The dross",
      "35d — The kingdom's blindness", "35e — What may be smelted", "35f — Forge and melt", "35g — Doors"]) {
      expect(production, `production claims Law 35 is in force but omits ${clause}`).toContain(clause)
    }
    for (const law of ["**Law 33a —", "**Law 38c —", "**Amendment 9 — Lots, the LIFO lens"]) {
      expect(production).toContain(law)
    }
    expect(production).not.toMatch(/Law 3[358][abc]? —[^\n]*\((?:revision )?proposed/)
  })
})
