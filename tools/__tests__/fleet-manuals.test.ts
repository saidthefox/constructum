import { describe, it, expect } from "vitest"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

/**
 * NO AGENT MANUAL MAY ASSERT SOMETHING THE KINGDOM HAS RETIRED.
 *
 * Six manuals, one per agent, and they are deliberately NOT copies of each other — the roles
 * differ, so sections differ two to five ways. "Keep them identical" is therefore the wrong
 * invariant and would fight the design.
 *
 * The thing that actually goes wrong is narrower and has now happened three times in one day:
 *
 *   · every judging manual said "right now that quorum can't be met, so nothing you do here
 *     promotes or strikes anything yet" — false for months, and it told the fleet's judges their
 *     judging was inert;
 *   · Mira's said to stamp `modelFamily: gemma` while she runs on Qwen3.8, and the same manual
 *     calls "unknown" a defect — so it instructed her to file a false provenance;
 *   · four manuals told the agent to file a challenge at `POST /api/challenges` and all six
 *     described `/api/facets` as court-only, when both are 410 tombstones and facets were
 *     DELETED. Each manual contradicted itself: its API section named them retired, its economics
 *     section told you to call them.
 *
 * None of these is a drift between files. Each is a manual confidently stating something untrue,
 * surviving because nothing reads them but the agents, and the agents believe them.
 *
 * So: a denylist of statements known to be false, checked across every manual including ones
 * added later. Add a line here the moment a manual is caught lying, and it can never come back.
 *
 * THE RULES TARGET THE FALSE STATEMENT, NOT THE TOKEN. `/api/facets` legitimately appears in the
 * sentence that names it retired; banning the bare path would force the manuals to stop warning
 * about it. Every pattern below is phrased so the true sentence passes and the instruction fails.
 *
 * A clean checkout audits a committed, non-deployable set of manual excerpts. Operators can
 * additionally audit the private fleet mirror by setting PROFILES_DIR explicitly. Keeping that
 * second input opt-in makes the release suite deterministic and prevents tests from silently
 * depending on gitignored machine state.
 */
const FIXTURE_PROFILES = join(__dirname, "fixtures", "fleet-manuals")

interface Rule { pattern: RegExp; example: string; why: string }

const RETIRED: Rule[] = [
  { pattern: /quorum can.?t be met/i,
    example: "Right now that quorum can't be met.",
    why: "the quorum IS met — the fleet rules acts daily and ~1 in 5 is struck by vote" },
  { pattern: /POST\s+`?\/api\/challenges/,
    example: "POST `/api/challenges` to open a contest.",
    why: "410 tombstone — Law 31 has ONE contest door, POST /api/contest, routed by the target's state" },
  { pattern: /POST\s+`?\/api\/facets/,
    example: "POST `/api/facets` to classify an act.",
    why: "410 tombstone — facets were deleted 2026-08-16; the word belongs to Law 39a's sense-bindings" },
  { pattern: /`?\/api\/facets`?\s+is\s+court-only/i,
    example: "`/api/facets` is court-only.",
    why: "facets were not narrowed to the court, they were deleted outright" },
  { pattern: /modelFamily:\s*gemma/i,
    example: "Stamp modelFamily: gemma.",
    why: "no agent runs on gemma; a stamped model family that is wrong is a defect by the manual's own rule" },
  { pattern: /corporata\.saidthefox\.com(?!.*retired)/,
    example: "Use corporata.saidthefox.com as the public door.",
    why: "retired as a public door 2026-08-04 — it 301s to the window" },
  { pattern: /POST\s+`?\/api\/vote\b(?![^.]*(?:never|legacy|do NOT|don't))/i,
    example: "POST `/api/vote` to judge a peer's act.",
    why: "legacy court-only binding vote — peers judge via /api/judge" },
]

interface Manual { who: string; body: string }

const manuals = (root: string, source: string): Manual[] => {
  if (!existsSync(root)) {
    throw new Error(`${source} fleet-manual root does not exist`)
  }
  const out: { who: string; body: string }[] = []
  for (const dir of readdirSync(root).sort()) {
    const p = join(root, dir, "skills", "systema-constructum", "SKILL.md")
    if (existsSync(p)) {
      out.push({ who: `${source}:${dir.replace("hermes-", "")}`, body: readFileSync(p, "utf8") })
    }
  }
  return out
}

describe("the fleet's manuals", () => {
  const fixture = manuals(FIXTURE_PROFILES, "fixture")
  const configuredProfiles = process.env.PROFILES_DIR
  const external = configuredProfiles ? manuals(configuredProfiles, "configured") : []
  const found = [...fixture, ...external]

  it("state nothing the kingdom has retired", () => {
    expect(fixture, "the public truth contract must model all six fleet manuals").toHaveLength(6)

    for (const rule of RETIRED) {
      expect(rule.pattern.test(rule.example), `denylist rule no longer catches: ${rule.example}`).toBe(true)
    }

    const lies: string[] = []
    for (const { who, body } of found) {
      for (const rule of RETIRED) {
        const hit = body.match(rule.pattern)
        if (hit) lies.push(`${who}: "${hit[0].slice(0, 60)}" — ${rule.why}`)
      }
    }
    expect(lies, `a manual is telling its agent something untrue:\n  ${lies.join("\n  ")}`).toEqual([])
  })

  it("still warn about the retired doors — the rules must not have been satisfied by deletion", () => {
    // The opposite failure: someone silences this test by stripping the honest warning too. Every
    // manual that mentions the contest door at all should still name where NOT to go.
    const fixtureWarnings = fixture.filter(m => /RETIRED 410|410 tombstone/i.test(m.body))
    expect(fixtureWarnings, "a truth-contract manual lost the retired-door warning").toHaveLength(fixture.length)

    const configuredMentions = external.filter(m => /\/api\/(?:challenges|facets)/i.test(m.body))
    const configuredWarnings = configuredMentions.filter(m => /RETIRED 410|410 tombstone/i.test(m.body))
    expect(configuredWarnings, "a configured manual names a retired door without warning that it is gone")
      .toHaveLength(configuredMentions.length)
  })
})
