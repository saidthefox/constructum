import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { nameNorm } from "../../../../core/names"
import { isDead } from "@/core/types"
import { commandState } from "@/lib/recordRuntime"
import { assertExactProjection, publicActStatus, shownLang, shownStatus } from "@/lib/publicFold"
import { amendment17InForce } from "@/lib/nextSeqDials"

/**
 * GET /api/word/<word> — the gem (Law 39a).
 *
 * A word shared by several concepts is a gem with facets: each facet is one binding of the
 * word to one concept — a label, with its sense as the inscription that tells the faces
 * apart. This is the word-view: a PROJECTION computed from the labels, grouped by the Law
 * 12-ii normalization across every language, asserted nowhere. No one files a facet; facets
 * fall out of names.
 *
 * Public and CORS-open like /api/acts — the window proxies it for the spectator PWA. Three
 * altitudes may meet here: the facets (word-as-name), any standing NAME_COLLISION_WITH edges
 * among the facet entries (the declared or discovered collisions), and — where someone has
 * filed the word itself as a subject under Law 3a — the word-entry rides along.
 */

const ok = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Access-Control-Allow-Origin": "*" } })

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS" },
  })
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ word: string }> }) {
  const { word } = await params
  const state = commandState()
  if (!state) return ok({ error: "canonical fold state is unavailable", source: "canonical-fold" }, 503)
  const norm = nameNorm(state) // the comparison in force (Law 12-ii; Amendment 16 Part E)
  const n = norm(decodeURIComponent(word ?? ""))
  if (!n) return ok({ error: "a word must survive normalization (Law 12-ii)" }, 400)

  const holders = state.names[n] ?? []
  if (!holders.length) {
    return ok({
      word: decodeURIComponent(word), norm: n, facets: [],
      source: { record: "canonical-fold", atSeq: state.seq, asOf: state.ts },
    }, 404)
  }
  const holderActs = holders.map(id => state.acts[id]).filter(Boolean)
  if (holderActs.length !== holders.length || holderActs.some(act => act.kind !== "ENTRY" && act.kind !== "LABEL")) {
    return ok({ error: "canonical name registry refers to an invalid act", source: "canonical-fold", recordSeq: state.seq }, 503)
  }
  const facetEntryIds = [...new Set(holderActs.map(act => act.kind === "ENTRY" ? act.id : act.entryId!).filter(Boolean))]
  const wordEntryNorms = new Set([norm(`the-word-${n}`), norm(`the-word-"${n}"` )])
  const wordEntryAct = Object.values(state.acts)
    .filter(act => act.kind === "ENTRY" && !isDead(act.status) && !!act.nameNorm && wordEntryNorms.has(act.nameNorm))
    .sort((a, b) => a.filedSeq - b.filedSeq || a.id.localeCompare(b.id))[0] ?? null
  const entryIds = [...new Set([...facetEntryIds, ...(wordEntryAct ? [wordEntryAct.id] : [])])]
  const labelIds = holderActs.filter(act => act.kind === "LABEL").map(act => act.id)
  const collisionActs = Object.values(state.acts)
    .filter(act => act.kind === "EDGE" && act.edgeType === "NAME_COLLISION_WITH" && !isDead(act.status))
    .filter(act => !!act.fromEntryId && !!act.toEntryId && facetEntryIds.includes(act.fromEntryId) && facetEntryIds.includes(act.toEntryId))

  try {
    const [entries, labels, collisions] = await Promise.all([
      prisma.entry.findMany({
        where: { id: { in: entryIds } },
        select: { id: true, canonicalName: true, status: true },
      }),
      prisma.label.findMany({
        where: { id: { in: labelIds } },
        select: { id: true, entryId: true, text: true, textNorm: true, lang: true, kind: true, sense: true, status: true },
      }),
      prisma.edge.findMany({
        where: { id: { in: collisionActs.map(act => act.id) } },
        select: { id: true, fromEntryId: true, toEntryId: true, status: true, note: true },
      }),
    ])
    assertExactProjection(entryIds, entries.map(entry => entry.id), "word entry")
    assertExactProjection(labelIds, labels.map(label => label.id), "word label")
    assertExactProjection(collisionActs.map(act => act.id), collisions.map(edge => edge.id), "word collision")
    const entryById = new Map(entries.map(entry => [entry.id, entry]))
    const labelById = new Map(labels.map(label => [label.id, label]))
    for (const entry of entries) {
      const act = state.acts[entry.id]
      if (!act || act.kind !== "ENTRY" || entry.status !== publicActStatus(act) || norm(entry.canonicalName) !== act.nameNorm) {
        throw new Error(`word entry ${entry.id} projection disagrees with canonical fold`)
      }
    }
    for (const label of labels) {
      const act = state.acts[label.id]
      if (!act || act.kind !== "LABEL" || label.entryId !== act.entryId || label.textNorm !== act.nameNorm ||
          label.status !== publicActStatus(act)) {
        throw new Error(`word label ${label.id} projection disagrees with canonical fold`)
      }
    }
    for (const edge of collisions) {
      const act = state.acts[edge.id]
      if (edge.status !== publicActStatus(act) || edge.fromEntryId !== act.fromEntryId || edge.toEntryId !== act.toEntryId) {
        throw new Error(`word collision ${edge.id} projection disagrees with canonical fold`)
      }
    }

    // One facet per canonical holder. Pending aliases are not facets: they join state.names only
    // after acceptance. ENTRY holders are their own canonical binding and need no duplicate
    // implementation-only Label row.
    const a17 = amendment17InForce(state)
    const facets = holderActs.map(act => {
      const entryId = act.kind === "ENTRY" ? act.id : act.entryId!
      const entry = entryById.get(entryId)!
      const label = act.kind === "LABEL" ? labelById.get(act.id)! : null
      return {
        entryId,
        canonicalName: entry.canonicalName,
        entryStatus: publicActStatus(state.acts[entryId]),
        text: label?.text ?? entry.canonicalName,
        // Amendment 17 (Law 39; decision 37): the canonical name is served with no tongue
        lang: shownLang(label?.kind ?? "CANONICAL", label?.lang ?? "en", a17),
        kind: label?.kind ?? "CANONICAL",
        sense: act.collisionSense ?? label?.sense ?? null,
        labelStatus: publicActStatus(act),
      }
    })
    const publicCollisions = collisions.map(edge => ({
      ...edge,
      status: shownStatus(state.acts[edge.id], a17),
    }))
    const wordEntry = wordEntryAct ? entryById.get(wordEntryAct.id) : null

    return ok({
      word: decodeURIComponent(word),
      norm: n,
      facetCount: facets.length,
      distinctConcepts: facetEntryIds.length,
      facets,
      collisions: publicCollisions,
      ...(wordEntry ? { wordEntry: { ...wordEntry, status: publicActStatus(wordEntryAct!) } } : {}),
      source: { record: "canonical-fold", atSeq: state.seq, asOf: state.ts },
    })
  } catch (error) {
    return ok({
      error: `word projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold", recordSeq: state.seq,
    }, 503)
  }
}
