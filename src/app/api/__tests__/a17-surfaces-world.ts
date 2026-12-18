import { AMENDMENT_16_DIALS, BODY_A16, COIN, recordedWorld, type ReaderWorld } from "./reader-world"
import { AMENDMENT_17, CARVE, CLAUSE, TRAILER_A17 } from "@/core/__tests__/a17world"
import type { CoreState } from "@/core/types"

/**
 * A world for Amendment 17's surfaces (CHECKLIST A2 to A9): the reader world of readers-release50.test.ts with the
 * amendment activated after some filings, so it holds what each surface must describe — an entry and its definition
 * filed as two acts before the amendment, still provisional; one filings, provisional and accepted; a provisional edge
 * and label; the four kinds of contest screen (a correction, a REPLACE of a definition filed before the amendment, a
 * STRIKE, a raid); an entry struck with a provisional edge and label on it (voided with it) and an accepted edge and
 * its accepted definition (struck with it); an edge rejected by its own ruling, and a one filing struck whole.
 */
export const BODY_A17 = `${CARVE}\n${CLAUSE}\n${TRAILER_A17}`

export function a17SurfacesWorld(): { world: ReaderWorld; state: CoreState; ids: Record<string, string> } {
  const w = recordedWorld()
  w.activate("amendment-16", AMENDMENT_16_DIALS)
  const author = w.agent("Author")
  const backer = w.agent("Backer")
  const contester = w.user("Contester")
  for (const [fp, n] of [[contester, 30], [backer, 6]] as const) {
    for (let i = 0; i < n; i++) w.rule(w.entry(fp, `${fp}-construct-${i}`, "made by people to persist"), "ACCEPTED")
  }
  // before Amendment 17: an entry and its definition, two acts, both still provisional; and a confirmed pair
  const twoActs = w.entry(author, "half-born-construct", "A construct people made, filed before the one filing.")
  const twoActsDef = w.define(author, twoActs, BODY_A16.replace("privileged program", "made program"))
  const old = w.entry(author, "operating-system-kernel", "People made the kernel so programs share one machine; its maintainers keep it.")
  w.rule(old, "ACCEPTED")
  const oldDef = w.define(author, old, BODY_A16)
  w.rule(oldDef, "ACCEPTED")
  w.activate("amendment-17", AMENDMENT_17)
  // after it: the one filing, provisional and accepted
  const fresh = w.filing(author, "fresh-construct", "A thing people made last week.", BODY_A17.replace("privileged program", "new program"))
  const shell = w.filing(author, "unix-shell", "A command interpreter people wrote.", BODY_A17.replace("privileged program", "program people type commands into"))
  w.rule(shell, "ACCEPTED")
  const edge = w.edge(author, shell, old, "DEPENDS_ON", "remove the kernel and the shell stops operating")
  const alias = w.label(author, shell, "command-shell")
  // the four kinds of screen
  const correction = w.contest(contester, {
    targetType: "ENTRY", targetId: shell, mode: "CORRECT", correction: { part: "scope", value: "made: the program people write and maintain" }, reasoning: "[1 made] it says why",
  })!
  const replace = w.contest(contester, {
    targetType: "DEFINITION", targetId: oldDef, defect: "PARAMETER_GAP", reasoning: "[5 carving] no persistence", mode: "REPLACE",
    replacementSpec: { body: BODY_A17.replace("privileged program", "privileged, maintained program") },
  })!
  const target = w.filing(author, "struck-target", "made", BODY_A17.replace("privileged program", "targeted program"))
  w.rule(target, "ACCEPTED")
  const strike = w.contest(contester, { targetType: "ENTRY", targetId: target, defect: "OUT_OF_SCOPE", reasoning: "[1 made] natural", mode: "STRIKE" })!
  w.attest(backer, "ENTRY", old, 2n)
  const raid = w.contest(contester, { targetType: "ENTRY", targetId: old, defect: "OUT_OF_SCOPE", reasoning: "[1 made] not made", coinsBase: COIN.toString() })!
  // an entry that falls: a provisional edge and label on it are voided with it; its accepted definition and an
  // accepted edge are struck with it
  const doomed = w.filing(author, "doomed-construct", "made", BODY_A17.replace("privileged program", "doomed program"))
  w.rule(doomed, "ACCEPTED")
  const doomedPipe = w.edge(author, doomed, old, "DEPENDS_ON", "remove the kernel and the doomed program stops operating")
  w.rule(doomedPipe, "ACCEPTED")
  const doomedEdge = w.edge(author, shell, doomed, "DEPENDS_ON", "remove it and the shell stops operating")
  const doomedLabel = w.label(author, doomed, "doomed-word")
  const fell = w.contest(contester, { targetType: "ENTRY", targetId: doomed, defect: "OUT_OF_SCOPE", reasoning: "[1 made] natural", mode: "STRIKE" })!
  w.rule(fell, "ACCEPTED", "CHALLENGE")
  // an edge its own ruling rejected, and a one filing struck whole: its definition is rejected by the filing's verdict
  const ruledOut = w.edge(author, old, shell, "DEPENDS_ON", "the kernel needs the shell")
  w.rule(ruledOut, "REJECTED")
  const struckFiling = w.filing(author, "struck-filing", "made", BODY_A17.replace("privileged program", "struck program"))
  w.rule(struckFiling, "REJECTED")
  return {
    world: w, state: w.sim.state,
    ids: {
      author, backer, contester, twoActs, twoActsDef, old, oldDef, fresh, freshDef: `${fresh}-def`, shell, shellDef: `${shell}-def`, edge, alias,
      correction, replace, target, strike, raid, doomed, doomedDef: `${doomed}-def`, doomedPipe, doomedEdge, doomedLabel, fell, ruledOut,
      struckFiling, struckFilingDef: `${struckFiling}-def`,
    },
  }
}
