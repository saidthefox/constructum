import { prisma } from "./prisma"
import { dialBool } from "@/core/dials"
import type { Challenge, CoreState } from "@/core/types"
import { canonicalPartValue, correctedDefinitionBody } from "@/core/corrections"
import { definitionPartsA17 } from "@/core/definitions"
import { canonicalDefinition } from "./definitionTruth"
import { entryReferent, type PublicReferent } from "./publicFold"
import { filedReferent, filedUnderAmendment17, shownActText, upheldCorrections } from "./shownText"

/** Agent access to the contest venue is constitutional state, not deploy-time configuration. */
export const contestOpenToAgents = (state: CoreState) => dialBool(state.dials, "CONTEST_AGENTS_OPEN")

export interface ScreenClaim {
  claim: string
  def: string
  /** ENTRY targets: the scope and the referent are the entry's own parts, and a contest of the
   *  entry may be about either (2026-10-16: judges of an entry screen were shown neither). */
  scope?: string
  referent?: PublicReferent
  /** DEFINITION targets: the referent of the definition's entry, which sets the test the carving
   *  must pass (Law 3b). */
  entryReferent?: PublicReferent
}

/**
 * Render a contested target down to a claim and note. The fold selects which acts exist, which
 * definition versions are live and the referent; PostgreSQL supplies only projected names and prose.
 * The prose is shown as the act stands (lib/shownText.ts): an entry's scope and a definition's body
 * with their upheld corrections applied, so a screen on a corrected act shows the act it contests.
 */
export async function screenClaim(
  targetType: string,
  targetId: string,
  state: CoreState,
): Promise<ScreenClaim | null> {
  const act = state.acts[targetId]
  if (!act || act.kind !== targetType) return null

  if (targetType === "EDGE") {
    const edge = await prisma.edge.findUnique({
      where: { id: targetId },
      include: { from: true, to: true },
    }).catch(() => null)
    return edge
      ? { claim: `${edge.from.canonicalName} —${edge.edgeType}→ ${edge.to.canonicalName}`, def: edge.note || "" }
      : null
  }

  if (targetType === "ENTRY") {
    const definitionActs = Object.values(state.acts).filter(candidate =>
      candidate.kind === "DEFINITION" &&
      candidate.entryId === targetId &&
      candidate.status !== "REJECTED" &&
      candidate.status !== "SUPERSEDED"
    )
    const entry = await prisma.entry.findUnique({
      where: { id: targetId },
      include: {
        definitions: {
          where: { id: { in: definitionActs.map(candidate => candidate.id) } },
          orderBy: { version: "desc" },
        },
      },
    }).catch(() => null)
    if (!entry) return null
    const definitions = entry.definitions.map(row => ({ ...row, status: state.acts[row.id].status }))
    const carving = canonicalDefinition(definitions)
    const scope = shownActText(state, "ENTRY", targetId, entry.scopeJustification ?? "").text
    return {
      claim: entry.canonicalName,
      def: (carving ? shownActText(state, "DEFINITION", carving.id, carving.body).text : "") || scope || "",
      scope,
      referent: entryReferent(act),
    }
  }

  if (targetType === "DEFINITION") {
    const definition = await prisma.definition.findUnique({
      where: { id: targetId },
      include: { entry: { select: { canonicalName: true } } },
    }).catch(() => null)
    const entryAct = act.entryId ? state.acts[act.entryId] : undefined
    return definition
      ? {
          claim: `definition of ${definition.entry.canonicalName}`, def: shownActText(state, "DEFINITION", targetId, definition.body).text,
          ...(entryAct ? { entryReferent: entryReferent(entryAct) } : {}),
        }
      : null
  }

  if (targetType === "LABEL") {
    const label = await prisma.label.findUnique({
      where: { id: targetId },
      include: { entry: { select: { canonicalName: true } } },
    }).catch(() => null)
    return label
      ? {
          claim: `“${label.text}” names ${label.entry.canonicalName}`,
          def: label.sense || `${label.lang} ${label.kind.toLowerCase()} label`,
        }
      : null
  }

  return null
}

/** What a correction's screen says when its proposed scope is the one the door cannot see (build spec 2.4). */
export const RESTATES_FILED_SCOPE =
  "the proposed scope reads as the scope this entry was filed with: Law 30 refuses a correction that names or restores it, and the door, which never hashed that scope, could not (decision 53)"

export interface CorrectionScreen {
  part: string
  standing: string | null
  proposed: string
  /** The part's value as filed: null only when the projection cannot supply the text. */
  asFiled: string | null
  /** The act's upheld corrections of this part, oldest first. */
  history: Array<{ value: string; upheldSeq: number }>
  /** Only on a scope correction of an entry filed before Amendment 17 whose proposed scope reads as the scope as filed. */
  restates?: string
  verdict: { ADVANCE: string; STRIKE: string }
}

/**
 * Amendment 17 Part O item 7.2 — the judge queue shows a correction as the part, the value standing and the value
 * proposed, beside the act. The standing value is the act as it stands: an entry's referent from the fold; its scope
 * as its last upheld scope correction set it, else as filed; a definition's part read from its body as filed with
 * its upheld corrections applied (the shown text the projector rebuilds). `standing` is null only when the projection
 * cannot supply the text, never invented.
 *
 * Beside them (decision 53), what the part held before: `asFiled`, its value as filed (an entry's scope from its row,
 * its referent as lib/shownText.ts recovers it, a definition's part read from its row's body), and `history`, the
 * values each upheld correction of the part set. So the judges see the reversion the door cannot: the scope of an entry
 * filed before Amendment 17 was never hashed, and a correction naming or restoring it reaches the screen, which says
 * so (`restates`).
 */
export async function correctionScreen(c: Challenge, state: CoreState): Promise<CorrectionScreen | null> {
  if (c.mode !== "CORRECT" || !c.correction) return null
  const { part, value } = c.correction
  const act = state.acts[c.targetId]
  const upheld = upheldCorrections(state, act)
  const history = upheld.filter(x => x.part === part).map(x => ({ value: x.value, upheldSeq: x.upheldSeq }))
  let standing: string | null = null
  let asFiled: string | null = null
  let restates: string | undefined
  if (act?.kind === "ENTRY" && part === "referent") {
    standing = entryReferent(act)
    asFiled = filedReferent(state, act) ?? null
  } else if (act?.kind === "ENTRY" && part === "scope") {
    asFiled = (await prisma.entry.findUnique({ where: { id: act.id }, select: { scopeJustification: true } }).catch(() => null))?.scopeJustification ?? null
    standing = history.at(-1)?.value ?? asFiled
    if (asFiled !== null && !filedUnderAmendment17(act) && canonicalPartValue("scope", value) === canonicalPartValue("scope", asFiled)) {
      restates = RESTATES_FILED_SCOPE
    }
  } else if (act?.kind === "DEFINITION") {
    const row = await prisma.definition.findUnique({ where: { id: act.id }, select: { body: true } }).catch(() => null)
    const partOf = (body: string | null) => {
      const parts = body ? definitionPartsA17(body) : null
      return parts ? (part === "examples" ? parts.clause : (parts as unknown as Record<string, string>)[part] ?? null) : null
    }
    if (row) {
      standing = partOf(correctedDefinitionBody(row.body, upheld))
      asFiled = partOf(row.body)
    }
  }
  return {
    part, standing, proposed: value, asFiled, history, ...(restates ? { restates } : {}),
    verdict: {
      ADVANCE: `the correction is right: the ${part} takes the proposed value; nothing is struck and the act stands`,
      STRIKE: `the correction is wrong: the ${part} keeps the value standing`,
    },
  }
}

/**
 * A definition's shown body (Part O item 2.5): its row's body as filed with its upheld corrections applied, and `then`
 * — a correction not yet filed — applied after them, as it would show if upheld. Null when the projection has no row
 * or the body has not the amended parts.
 */
export async function shownDefinitionBody(state: CoreState, definitionId: string, then?: { part: string; value: string }): Promise<string | null> {
  const act = state.acts[definitionId]
  if (!act || act.kind !== "DEFINITION") return null
  const applied = (act.corrections ?? []).map(fact => state.challenges[fact.challengeId]?.correction).filter(x => x !== undefined)
  const row = await prisma.definition.findUnique({ where: { id: definitionId }, select: { body: true } }).catch(() => null)
  return row ? correctedDefinitionBody(row.body, then ? [...applied, then] : applied) : null
}
