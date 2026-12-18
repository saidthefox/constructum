import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { RETIRED_DOORS } from "../../proxy"

const authoritativeRoutes = [
  "entries/route.ts",
  "definitions/route.ts",
  "edges/route.ts",
  "labels/route.ts",
  "judge/route.ts",
  "stake/route.ts",
  "contest/route.ts",
  "incoherent/route.ts",
  "nudge/route.ts",
  "gallery/route.ts",
  "admin/promote/route.ts",
  "admin/rule-raid/route.ts",
  "admin/resolve-challenge/route.ts",
] as const

const source = (relative: string) =>
  readFileSync(join(process.cwd(), "src/app/api", relative), "utf8")

const retiredMutationHelpers = new RegExp(
  "\\b(?:checkAndConsumeFilingBudget|ensureCanonicalLabel|declareCollision|flagIncoherent|" +
  "stakeToEscrow|releaseHoldback|resolveNudgesFor|maybeAutoAdvance|resolveRaidScreen|" +
  "maybeRuleContest|reviveVoidedVote|applyRulingEffects|claimRuling|ruleRaid|" +
  "executeContestRuling|openOrJoinRaid|spendStake)\\s*\\(",
)

describe("authoritative write boundary", () => {
  for (const route of authoritativeRoutes) {
    it(`${route} can mutate game state only through submitCommand`, () => {
      const text = source(route)
      expect(text).toContain("submitCommand(")
      expect(text).toContain("commandId(request)")
      expect(text).not.toMatch(/\bflipped\s*\(/)
      expect(text).not.toMatch(/\bshadowEmit\s*\(/)
      expect(text).not.toMatch(/prisma\.\$transaction\s*\(/)
      expect(text).not.toMatch(
        /prisma\.[A-Za-z0-9_]+\.(?:create|createMany|update|updateMany|delete|deleteMany|upsert)\s*\(/,
      )
      expect(text).not.toMatch(retiredMutationHelpers)
    })
  }

  it("self-service registration remains a physical tombstone", () => {
    const text = source("auth/register/route.ts")
    expect(text).not.toMatch(/\bflipped\s*\(/)
    expect(text).not.toMatch(/\bprisma\b|\bhash\s*\(|\bsignUserToken\s*\(/)
  })

  it("identity ceremonies have no legacy-chain fallback", () => {
    const files = [
      join(process.cwd(), "src/lib/house.ts"),
      join(process.cwd(), "src/app/api/house/mint-human/route.ts"),
      join(process.cwd(), "src/app/api/house/mint-agent/route.ts"),
    ]
    for (const file of files) {
      const text = readFileSync(file, "utf8")
      expect(text).not.toMatch(/\bflipped\s*\(/)
      expect(text).not.toMatch(/chainWritesClosed|CHAIN_HEADERS|\/blocks`/)
    }
  })

  it("generated-ID identity ceremonies retain durable response reconciliation", () => {
    const files = [
      "house/found/route.ts",
      "house/mint-human/route.ts",
      "house/mint-agent/route.ts",
      "admin/lineages/route.ts",
    ]
    for (const file of files) {
      expect(source(file)).toContain("withCeremonyReceipt(")
    }
    const recordFiles = [
      join(process.cwd(), "src/lib/house.ts"),
      join(process.cwd(), "src/app/api/house/mint-human/route.ts"),
      join(process.cwd(), "src/app/api/house/mint-agent/route.ts"),
      join(process.cwd(), "src/app/api/admin/lineages/route.ts"),
    ]
    for (const file of recordFiles) {
      expect(readFileSync(file, "utf8")).toContain("submitCeremonyCommand(")
    }
  })

  it("describes the Lineage guard as an existing instance-and-fold gate", () => {
    const text = source("admin/lineages/route.ts")
    expect(text).toContain("the Lineage creation gate is not open")
    expect(text).not.toContain("could not open the staging pilot")
  })

  it("keeps the duplicate admin agent mint retired", () => {
    const text = source("admin/agents/route.ts")
    expect(text).toContain("status: 410")
    expect(text).toContain("/api/house/mint-agent")
    expect(text).not.toMatch(/request\.json\s*\(/)
    expect(text).not.toMatch(/\b(?:withCeremonyReceipt|submitCeremonyCommand|ensureChainKey|randomBytes)\s*\(/)
    expect(text).not.toMatch(
      /prisma\.[A-Za-z0-9_]+\.(?:create|createMany|update|updateMany|delete|deleteMany|upsert)\s*\(/,
    )
  })

  it("the public House mint owns its permanent agent names", () => {
    const text = source("house/mint-agent/route.ts")
    expect(text).toContain("reservePublicAgentName(tx)")
    expect(text).toContain("agent names are assigned by mint order")
    expect(text).toContain("FOUNDING_FLEET_AGENT_IDS")
    expect(text).toContain("mintCountWhere(h.id)")
    expect(text).not.toContain("count({ where: { houseId: h.id } })")
    expect(text).not.toContain("rawLabel")
    expect(text).not.toContain("labelRefusal")
  })

  it("does not let deployment configuration close the canonical human seat", () => {
    const text = source("house/mint-human/route.ts")
    expect(text).not.toContain("MINT_HUMANS_OPEN")
    expect(text).toContain('dialNum(state.dials, "HOUSE_HUMAN_SLOTS")')
  })

  it("keeps parity execution and evidence outside the application boundary", () => {
    const text = source("admin/shadow-diff/route.ts")
    expect(text).toContain("export async function POST")
    expect(text).not.toContain("export const POST = latest")
    expect(text).toContain("shadow-diff execution and evidence moved outside the web process")
    expect(text).toContain("status: 410")
    expect(text).not.toMatch(/\b(?:fold|diffStates|runShadowDiff)\s*\(/)
    expect(text).not.toMatch(/\bprisma\b|events\.jsonl|diff-latest\.json|SHADOW_LOG_DIR/)
  })

  it("keeps record genesis and replacement outside the application boundary", () => {
    expect(existsSync(join(process.cwd(), "src/app/api/admin/shadow-genesis/route.ts"))).toBe(false)
    expect(RETIRED_DOORS["/api/admin/shadow-genesis"]).toMatch(/offline, stopped, evidence-bound recovery ceremony/)
  })

  it("keeps generic governance dial writes outside the application boundary", () => {
    const text = source("admin/shadow-dial/route.ts")
    expect(text).toContain("status: 410")
    expect(text).not.toMatch(/request\.json\s*\(|\b(?:shadowSubmit|submitCommand|governanceFp|commandId)\s*\(/)
    expect(text).not.toContain("DIAL_SET\"")
    const console = readFileSync(join(process.cwd(), "src/components/AdminConsole.tsx"), "utf8")
    expect(console).not.toMatch(/fetch\(["']\/api\/admin\/shadow-dial["'],\s*\{[^}]*method:\s*["']POST["']/s)
    expect(console).not.toMatch(/Configure Receipt Realm|Activate V3 Proof|Open Canary Sitting|Close Forge/)
    expect(console).toContain("deliberately read-only")
  })

  it("keeps the generic actor/kind command injector retired", () => {
    expect(existsSync(join(process.cwd(), "src/app/api/admin/shadow-submit/route.ts"))).toBe(false)
    expect(RETIRED_DOORS["/api/admin/shadow-submit"]).toMatch(/not a canonical repair surface/)
  })

  it("keeps the sealed-chain fleet-binding ceremony retired", () => {
    expect(existsSync(join(process.cwd(), "src/app/api/house/bind/route.ts"))).toBe(false)
    expect(RETIRED_DOORS["/api/house/bind"]).toMatch(/sealed coin-era chain/)
    const proxy = readFileSync(join(process.cwd(), "src/proxy.ts"), "utf8")
    expect(proxy).not.toContain("x-fleet-bind-key")
    expect(proxy).not.toMatch(/\b(?:signPayload|ensureChainKey|prisma)\b/)
  })

  it("answers every retired door from the one table and keeps no handler behind it", () => {
    for (const path of Object.keys(RETIRED_DOORS)) {
      expect(path.startsWith("/api/")).toBe(true)
      expect(existsSync(join(process.cwd(), "src/app", path, "route.ts")), path).toBe(false)
      expect(RETIRED_DOORS[path]).toMatch(/^retired — /)
    }
    for (const retiredPath of ["/api/vote", "/api/admin/void-strike"]) expect(RETIRED_DOORS).toHaveProperty(retiredPath)
  })

  it("keeps historical reconciliation instruments report-only below the route boundary", () => {
    const files = ["reconcile.ts", "backfill.ts", "sweep.ts"]
    for (const file of files) {
      const text = readFileSync(join(process.cwd(), "src/lib", file), "utf8")
      expect(text).not.toMatch(/\b(?:anchorAcceptance|anchorChallengeResolution|supersedeAct|refundStakes|voidJudgeVotes|expireStaleRaids)\s*\(/)
      expect(text).not.toMatch(/\b(?:dryRun|report\.dryRun)\s*(?:===?|!==?)\s*false|!dryRun/)
    }
  })

  it("v2 status and history reads do not wake the retired v1 writer", () => {
    const text = readFileSync(join(process.cwd(), "src/lib/recordRuntime.ts"), "utf8")
    const status = text.slice(text.indexOf("export function getFlipWriterStatus"), text.indexOf("/** The court's shadow actor"))
    expect(status.indexOf("if (runtime.v2Writer)")).toBeGreaterThanOrEqual(0)
    expect(status.indexOf("if (runtime.v2Writer)")).toBeLessThan(status.indexOf("const legacy = getWriter()"))
    expect(text).toContain("return runtime.v2Writer?.events ?? getWriter().events")
  })
})
