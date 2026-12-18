import { NextRequest, NextResponse } from "next/server"
import { canonicalDefinition } from "@/lib/definitionTruth"
import { prisma } from "@/lib/prisma"
import { assertExactProjection, entryReferent, foldedAttesters, publicActStatus, shownAs, shownStatus } from "@/lib/publicFold"
import { parseTrailer, readsFourFields } from "@/lib/trailer"
import { commandState } from "@/lib/recordRuntime"
import { entryHowToContest } from "@/lib/contestHowTo"
import { amendment17InForce } from "@/lib/nextSeqDials"
import { correctability, definitionShown, entryShown } from "@/lib/shownText"
import { isDead } from "@/core/types"
import { oneFilingMark } from "@/lib/oneFiling"

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const state = commandState()
  if (!state) return NextResponse.json({ error: "canonical fold state is unavailable", source: "canonical-fold" }, { status: 503 })
  const entryAct = state.acts[id]
  if (!entryAct || entryAct.kind !== "ENTRY") return NextResponse.json({ error: "Entry not found" }, { status: 404 })

  const definitionActs = Object.values(state.acts).filter(act => act.kind === "DEFINITION" && act.entryId === id)
  const edgeActs = Object.values(state.acts).filter(act =>
    act.kind === "EDGE" && !isDead(act.status) && (act.fromEntryId === id || act.toEntryId === id),
  )
  const fromIds = edgeActs.filter(act => act.fromEntryId === id).map(act => act.id)
  const toIds = edgeActs.filter(act => act.toEntryId === id).map(act => act.id)

  const entry = await prisma.entry.findUnique({
    where: { id },
    include: {
      definitions: { where: { id: { in: definitionActs.map(act => act.id) } }, orderBy: { version: "desc" } },
      edgesFrom: { where: { id: { in: fromIds } } },
      edgesTo: { where: { id: { in: toIds } } },
    },
  })

  if (!entry) {
    return NextResponse.json({ error: "entry projection is not caught up with the canonical record", source: "canonical-fold", recordSeq: state.seq }, { status: 503 })
  }
  try {
    if (entry.status !== publicActStatus(entryAct)) throw new Error(`entry ${id} has stale projected status`)
    assertExactProjection(definitionActs.map(act => act.id), entry.definitions.map(definition => definition.id), `entry ${id} definitions`)
    assertExactProjection(fromIds, entry.edgesFrom.map(edge => edge.id), `entry ${id} outgoing edges`)
    assertExactProjection(toIds, entry.edgesTo.map(edge => edge.id), `entry ${id} incoming edges`)
    for (const definition of entry.definitions) {
      const act = state.acts[definition.id]
      if (definition.entryId !== act.entryId || definition.status !== publicActStatus(act) ||
          (act.version !== undefined && definition.version !== act.version)) {
        throw new Error(`definition ${definition.id} disagrees with canonical fold`)
      }
    }
    for (const edge of [...entry.edgesFrom, ...entry.edgesTo]) {
      const act = state.acts[edge.id]
      if (edge.status !== publicActStatus(act) || edge.fromEntryId !== act.fromEntryId ||
          edge.toEntryId !== act.toEntryId || edge.edgeType !== act.edgeType) {
        throw new Error(`edge ${edge.id} disagrees with canonical fold`)
      }
    }
  } catch (error) {
    return NextResponse.json({
      error: `entry projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold", recordSeq: state.seq,
    }, { status: 503 })
  }

  // Amendment 17 (build spec 2.4): each act shows as it stands, its upheld corrections applied, read from the fold
  // (lib/shownText.ts); a corrected one carries its text as filed and its corrections. While the amendment is in force,
  // `correctable` and `filedUnderAmendment17` say what a correction reaches now. With no correction and the amendment
  // absent, every object below is release 50's.
  const a17 = amendment17InForce(state)
  // Each version carries its Law 6 trailer as the door reads it (lib/trailer.ts): `start` is where
  // the trailer begins in `body`, so a reader splits the carving from it without a parser of its
  // own; null when the body does not end with one. Amendment 17's four fields are read once the
  // record holds the amendment (readsFourFields). And its attesters, published with the act
  // (Laws 22-i, 32).
  const fourFields = readsFourFields(state)
  const definitions = entry.definitions.map(definition => {
    const { body, ...shown } = definitionShown(state, definition)
    return {
      ...definition, body, status: publicActStatus(state.acts[definition.id]),
      trailer: parseTrailer(body, fourFields),
      attesters: foldedAttesters(state, "DEFINITION", definition.id),
      ...shown, ...correctability(state, state.acts[definition.id], a17),
    }
  })
  const edgesFrom = entry.edgesFrom.map(edge => ({ ...edge, status: shownStatus(state.acts[edge.id], a17) }))
  const edgesTo = entry.edgesTo.map(edge => ({ ...edge, status: shownStatus(state.acts[edge.id], a17) }))

  // Current definition: highest-version ACCEPTED, fallback to highest-version PROVISIONAL
  const currentDef = canonicalDefinition(definitions)
  // Amendment 17 (Law 15; Part N item 2): each version is served with the shown word, PROVISIONAL for one awaiting
  // judgment, and one that fell with its entry carries shownAs. The current definition is selected above from release
  // 50's words, as it always was, and served the same way. The one this entry's one filing carried is marked
  // `oneFiling: { entryId }` (Part K item 2): while the filing is judged, a nudge points at the entry and a flag counts there.
  const shownDefinition = <T extends { id: string }>(definition: T): T => {
    if (!a17) return definition
    const act = state.acts[definition.id]
    const fellWith = shownAs(state, act)
    return { ...definition, status: shownStatus(act, true), ...(fellWith ? { shownAs: fellWith } : {}), ...oneFilingMark(act, true) }
  }

  // Open challenges targeting this entry
  const challengeStates = Object.values(state.challenges).filter(challenge =>
    challenge.targetType === "ENTRY" && challenge.targetId === id && challenge.status === "PENDING",
  )
  const challenges = await prisma.challenge.findMany({
    where: { id: { in: challengeStates.map(challenge => challenge.id) } },
    orderBy: { createdAt: "desc" },
  })
  try {
    assertExactProjection(challengeStates.map(challenge => challenge.id), challenges.map(challenge => challenge.id), `entry ${id} challenges`)
    for (const challenge of challenges) {
      const folded = state.challenges[challenge.id]
      if (challenge.targetType !== folded.targetType || challenge.targetId !== folded.targetId ||
          challenge.status !== folded.status || challenge.authorFingerprint !== folded.authorFp) {
        throw new Error(`challenge ${challenge.id} disagrees with canonical fold`)
      }
    }
  } catch (error) {
    return NextResponse.json({
      error: `challenge projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold", recordSeq: state.seq,
    }, { status: 503 })
  }

  // Recent contributions related to this entry
  const contributions = await prisma.contribution.findMany({
    where: { OR: [{ actId: id }, { actId: { in: entry.definitions.map(d => d.id) } }] },
    orderBy: { createdAt: "desc" },
    take: 20,
  })

  // 2026-10-16 (keeper, D2): beside each part of the entry, how to contest it under today's rules —
  // the record that holds the part, the route a contest takes now, and the exact call. Read from
  // the same fold cut; lib/contestHowTo.ts holds the words every surface shares.
  // From Amendment 17 the parts are its own: each one's Law 18b item, routing by another player's attestation, and a
  // correction's route beside each part it reaches (build spec 2.2).
  const howToContest = entryHowToContest(state, id, currentDef?.id ?? null, [...new Set([...edgesFrom, ...edgesTo].map(edge => edge.id))], { a17 })

  const { scopeJustification, referent: _referent, ...entryAsShown } = entryShown(state, entry)
  return NextResponse.json({
    entry: {
      ...entry,
      scopeJustification,
      status: shownStatus(entryAct, a17),
      referent: entryReferent(entryAct),
      attesters: foldedAttesters(state, "ENTRY", id),
      definitions: definitions.map(shownDefinition),
      edgesFrom,
      edgesTo,
      currentDefinition: currentDef && shownDefinition(currentDef),
      ...entryAsShown, ...correctability(state, entryAct, a17),
    },
    // A correction names no defect: its projected challengeType is the column's placeholder, never shown as one.
    challenges: challenges.map(challenge => {
      const correction = state.challenges[challenge.id]?.correction
      if (challenge.mode !== "CORRECT" || !correction) return challenge
      const { challengeType: _placeholder, ...row } = challenge
      return { ...row, correction: { part: correction.part, proposed: correction.value } }
    }),
    contributions,
    howToContest,
    source: { record: "canonical-fold", atSeq: state.seq, asOf: state.ts },
  })
}
