import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { EXAMPLES_SHAPE, TRAILER_SHAPE_A17, trailerError } from "@/core/definitions"
import { EDGE_TYPES, LAW_EDGE_TYPES, RETIRED_EDGE_TYPES } from "@/core/types"
import { TRAILER_FORMAL_MAX } from "./trailerGuard"
import * as A17 from "./a17Canon"

/**
 * The canon's copy in this repository (Amendment 17 finish pass, section 0): its bytes pinned by sha256, and every
 * getter in lib/a17Canon.ts giving the canon's own string, read here from the file and never retyped.
 */
const bytes = readFileSync(join(process.cwd(), "src/lib/a17-canon.json"))
const canon = JSON.parse(bytes.toString("utf8"))
const at = (path: string): unknown => path.split(".").reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], canon)

describe("the Amendment 17 canon (src/lib/a17-canon.json)", () => {
  it("is the canon, byte for byte", () => {
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(A17.A17_CANON_SHA256)
    expect(canon.canon).toBe("systema-amendment-17-surface-canon")
    expect(A17.A17_CANON_VERSION).toBe(canon.version)
  })

  it("gives each text as the canon holds it", () => {
    const pairs: Array<[string, string]> = [
      [A17.law18bBlock("filing"), "law18b.lists.filing.block.text"],
      [A17.law18bBlock("edge"), "law18b.lists.edge.block.text"],
      [A17.law18bBlock("label"), "law18b.lists.label.block.text"],
      [A17.law18bStrike(), "law18b.strike.law.text"],
      [A17.trailerShape(), "trailer.shape.text"],
      [A17.trailerForFilers(), "trailer.forFilers.text"],
      [A17.trailerDefect(), "trailer.forJudges.defect.text"],
      [A17.trailerEpochLaw(), "trailer.epochLaw.text"],
      [A17.trailerEpochNotRead(), "trailer.epochNotRead.text"],
      [A17.trailerEpochRefused(), "trailer.epochRefused.text"],
      [A17.examplesShape(), "examplesClause.shape.text"],
      [A17.examplesRule(), "examplesClause.rule.text"],
      [A17.examplesLimits(), "examplesClause.limits.text"],
      [A17.examplesJudges(), "examplesClause.judges.text"],
      [A17.examplesStanding(), "examplesClause.standing.text"],
      [A17.oneFilingLaw(), "oneFiling.law.oneFiling.text"],
      [A17.oneFilingSlot(), "oneFiling.law.slot.text"],
      [A17.oneFilingInflight(), "oneFiling.law.inflight.text"],
      [A17.oneFilingBudgetNeed(), "oneFiling.budget.need.text"],
      [A17.defineRepair(), "oneFiling.calls.toolbox.define.text"],
      [A17.fileDefinitionRepair(), "oneFiling.calls.mcp.fileDefinition.text"],
      [A17.labelTongueRule(), "labels.rule.text"],
      [A17.labelRefusedCodes(), "labels.refusedCodes.text"],
      [A17.labelLangField(), "labels.field.text"],
      [A17.canonicalNameServed(), "labels.canonicalNameServed.text"],
      [A17.canonicalNameTongue(), "labels.canonicalName.text"],
      [A17.labelFlag(), "labels.flagDraft.text"],
      [A17.provisionalWord(), "status.provisional.text"],
      [A17.voidedWithItsEntry(), "status.voidedWithItsEntry.text"],
      [A17.struckWithItsEntry(), "status.struckWithItsEntry.text"],
      [A17.statusLaw(), "status.law.text"],
      [A17.scopeOneWording(), "scope.oneWording.text"],
      [A17.scopeLaw3c(), "scope.law3c.text"],
      [A17.scopeDoorMessage(), "scope.doorMessage.text"],
      [A17.law33Uncarved(), "law33.uncarved.text"],
      [A17.edgeTypesLaw(), "retiredEdgeTypes.law.text"],
      [A17.retiredEdgeTypeSchema("EXPLICIT_FORM_OF"), "retiredEdgeTypes.schema.EXPLICIT_FORM_OF.text"],
      [A17.retiredEdgeTypeSchema("SUPERSEDES"), "retiredEdgeTypes.schema.SUPERSEDES.text"],
      [A17.contestCostsAnchor(), "leadDecisions.contestCostsAnchor.text"],
    ]
    for (const [got, path] of pairs) expect(got, path).toBe(at(path))
    expect(A17.law18bLists()).toEqual({
      "18b-i": at("law18b.lists.filing.block.text"),
      "18b-ii": at("law18b.lists.edge.block.text"),
      "18b-iii": at("law18b.lists.label.block.text"),
      "18b-iv": at("law18b.strike.law.text"),
    })
    expect(A17.sweepLands()).toEqual({ from: at("sweep.lands.from"), to: at("sweep.lands.to") })
    expect(A17.lawEdgeTypes()).toEqual(at("retiredEdgeTypes.laws.lawEdgeTypes"))
    const { from: _from, note: _note, ...which } = canon.law18b.whichList
    expect(A17.law18bWhichList()).toEqual(which)
    for (const [type, kind] of [["ENTRY", "filing"], ["DEFINITION", "filing"], ["EDGE", "edge"], ["LABEL", "label"], ["CHALLENGE", null]] as const) {
      expect(A17.law18bKindFor(type)).toBe(kind)
    }
    expect(A17.law18bItemWord("filing", 7)).toBe("examples")
    expect(A17.law18bItemWord("edge", 4)).toBe("object level")
    expect(A17.law18bItemWord("label", 3)).toBeNull()
  })

  it("fills the lead's two templates, leaving no placeholder", () => {
    expect(A17.formalBound(201)).toBe(String(at("leadDecisions.formalBound.text")).replace("{n}", "201"))
    expect(A17.contestCostsA17("2", "1")).toBe(String(at("leadDecisions.contestCostsA17.text")).replace("{challengeStake}", "2").replace("{raidMin}", "1"))
    expect(A17.contestCostsA17("2", "1")).not.toMatch(/[{}]/)
    expect(A17.contestCostsA17("2", "1").startsWith(A17.contestCostsAnchor())).toBe(true)
  })

  it("agrees with the core where the core holds the same text", () => {
    expect(A17.trailerShape()).toBe(TRAILER_SHAPE_A17)
    expect(A17.examplesShape()).toBe(EXAMPLES_SHAPE)
    const epoch = "A shell reads commands.\ne.g.: bash; zsh\n[formal: testa | substrate: matter | horizon: generations | explicit: yes | epoch: 0.50]"
    expect(`${trailerError(epoch, 4)} (Amendment 17)`).toBe(A17.trailerEpochRefused())
    // the formal bound's words are the guard's own, at its own limit
    expect(A17.formalBound(201)).toBe(`the Law 6 trailer's formal name is 201 characters; the limit is ${TRAILER_FORMAL_MAX} — a formal name is a name, not a description`)
    // the laws' seven types are the door's, in its order, less the two it retires
    expect(A17.lawEdgeTypes()).toEqual(LAW_EDGE_TYPES)
    expect(canon.retiredEdgeTypes.types).toEqual([...RETIRED_EDGE_TYPES])
    expect([...EDGE_TYPES].sort()).toEqual([...LAW_EDGE_TYPES, ...RETIRED_EDGE_TYPES].sort())
  })
})

describe("the canon's generator (testdata/a17-canon)", () => {
  // The door's words make_canon.py reads (core_texts.json) are what this checkout's core answers: a core change that
  // moves one fails here until the canon is regenerated (the lawbook checkout it also reads is outside this repository)
  // and every copy replaced, as the correction vectors are kept.
  it("reads the door's words this checkout's core gives", () => {
    const root = process.cwd()
    const run = spawnSync(join(root, "node_modules", ".bin", "tsx"), [join(root, "testdata", "a17-canon", "core_texts.mts")], {
      cwd: root, encoding: "utf8", env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" }, timeout: 60_000, maxBuffer: 16 << 20,
    })
    expect(run.error).toBeUndefined()
    expect(run.status, run.stderr).toBe(0)
    expect(run.stdout).toBe(readFileSync(join(root, "testdata", "a17-canon", "core_texts.json"), "utf8"))
  }, 60_000)
})
