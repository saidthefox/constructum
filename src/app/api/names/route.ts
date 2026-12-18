import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { nameNorm } from "@/lib/labels"
import { commandState } from "@/lib/recordRuntime"
import { assertExactProjection, publicActStatus, shownLang } from "@/lib/publicFold"
import { amendment17InForce } from "@/lib/nextSeqDials"

export const dynamic = "force-dynamic"

/**
 * GET /api/names — the name index: every word that resolves to a concept, and nothing else.
 *
 * Built 2026-08-01 because name→id resolution was going through /api/graph, which carries the
 * full definition text of every entry: 1.39 MB fetched to look up one word, on every filing
 * turn, by every harness (runner taken-names, MCP file_edge/file_label, the browser runner).
 *
 * It is also alias-aware, which /api/graph never was: since Law 39 a concept may be reached by
 * any of its accepted names in any language, so a resolver reading only canonicalName would
 * fail to find `cemetery` when handed `graveyard`. Canonical names come first, so a canonical
 * always wins a tie against an alias.
 *
 * ?q= filters by normalized substring (the Law 12 normalization) — a targeted lookup is a few
 * hundred bytes rather than the whole index.
 */
const cors = (data: unknown, status = 200) => {
  const r = NextResponse.json(data as object, { status })
  r.headers.set("Access-Control-Allow-Origin", "*")
  return r
}
export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*" } })
}

export async function GET(req: NextRequest) {
  const q = new URL(req.url).searchParams
  const resolve = (q.get("resolve") || "").trim()
  const wantAll = q.get("status") === "all"     // default: only names that still stand
  const state = commandState()
  if (!state) return cors({ error: "canonical fold state is unavailable", source: "canonical-fold" }, 503)
  const normalizeLabel = nameNorm(state) // the comparison in force (Law 12-ii; Amendment 16 Part E)
  const needle = normalizeLabel(q.get("q") || "")

  // state.names is the constitutional name registry: entries reserve their canonical name at
  // filing, accepted aliases join it, rejection releases it, and Law 30 transfers old names to
  // successors. PostgreSQL supplies spelling/language only and must contain every selected act.
  const heldIds = new Set(Object.values(state.names).flat())
  // An entry's canonical name is usually held by its CANONICAL LABEL act (the lblcn… acts of pre-flip
  // entries, and the compound filing's label after it), not by the entry id. That label is the entry's
  // own claim, so it holds the entry here; canonical labels are never listed separately. Before
  // 2026-10-03 this read only entry-held names: the index served 326 of ~3,400 names and ?resolve=
  // answered null for held names, which the MCP's file_entry preflight took as "free".
  const canonicalEntryId = (id: string) => {
    const act = state.acts[id]
    return act?.kind === "LABEL" && act.canonical && act.entryId ? act.entryId : null
  }
  const heldEntryIds = new Set([...heldIds].map(id => canonicalEntryId(id) ?? id))
  const entryActs = Object.values(state.acts)
    .filter(act => act.kind === "ENTRY" && (wantAll || heldEntryIds.has(act.id)))
  const labelActs = Object.values(state.acts)
    .filter(act => act.kind === "LABEL" && !act.canonical && (wantAll || heldIds.has(act.id)))

  try {
    const [entries, labels] = await Promise.all([
      prisma.entry.findMany({
        where: { id: { in: entryActs.map(act => act.id) } },
        select: { id: true, canonicalName: true, status: true },
        orderBy: { createdAt: "asc" },
      }),
      prisma.label.findMany({
        where: { id: { in: labelActs.map(act => act.id) } },
        select: {
          id: true, entryId: true, text: true, textNorm: true, kind: true, lang: true, status: true,
          entry: { select: { canonicalName: true, status: true } },
        },
        orderBy: { createdAt: "asc" },
      }),
    ])
    assertExactProjection(entryActs.map(act => act.id), entries.map(entry => entry.id), "name-entry")
    assertExactProjection(labelActs.map(act => act.id), labels.map(label => label.id), "name-label")
    const entryById = new Map(entries.map(entry => [entry.id, entry]))
    const labelById = new Map(labels.map(label => [label.id, label]))
    for (const entry of entries) {
      const act = state.acts[entry.id]
      if (entry.status !== publicActStatus(act) || normalizeLabel(entry.canonicalName) !== act.nameNorm) {
        throw new Error(`entry name ${entry.id} projection disagrees with canonical fold`)
      }
    }
    for (const label of labels) {
      const act = state.acts[label.id]
      const entryAct = act.entryId ? state.acts[act.entryId] : undefined
      if (!entryAct || entryAct.kind !== "ENTRY" || label.entryId !== act.entryId ||
          label.status !== publicActStatus(act) || label.entry.status !== publicActStatus(entryAct) ||
          label.textNorm !== act.nameNorm) {
        throw new Error(`label name ${label.id} projection disagrees with canonical fold`)
      }
    }

    // Amendment 17 (Law 39; decision 37): the canonical name is served with no tongue
    const a17 = amendment17InForce(state)
    const publicName = (id: string) => {
      const viaCanonicalLabel = canonicalEntryId(id)
      if (viaCanonicalLabel) id = viaCanonicalLabel
      const act = state.acts[id]
      if (!act) return null
      if (act.kind === "ENTRY") {
        const entry = entryById.get(id)
        return entry ? {
          id, name: entry.canonicalName, matched: entry.canonicalName,
          norm: normalizeLabel(entry.canonicalName), kind: "CANONICAL" as const,
          lang: shownLang("CANONICAL", "en", a17), status: publicActStatus(act),
        } : null
      }
      if (act.kind === "LABEL") {
        const label = labelById.get(id)
        return label ? {
          id: label.entryId, name: label.entry.canonicalName, matched: label.text,
          norm: label.textNorm, kind: label.kind, lang: shownLang(label.kind, label.lang, a17),
          status: publicActStatus(state.acts[label.entryId]), labelStatus: publicActStatus(act),
        } : null
      }
      return null
    }

    // One canonical resolution door for every client. Text resolution follows the fold's holder
    // order, preferring a canonical entry claim over an alias when both spellings match.
    if (resolve) {
      const direct = state.acts[resolve]
      if (direct?.kind === "ENTRY" && entryById.has(resolve)) {
        const found = publicName(resolve)!
        return cors({ resolution: { id: found.id, name: found.name, kind: "ID", status: found.status }, source: { record: "canonical-fold", atSeq: state.seq } })
      }
      const textNorm = normalizeLabel(resolve)
      const candidates = (wantAll
        ? [...entryActs, ...labelActs].filter(act => act.nameNorm === textNorm).sort((a, b) => a.filedSeq - b.filedSeq).map(act => act.id)
        : state.names[textNorm] ?? [])
        .map(publicName).filter((name): name is NonNullable<typeof name> => !!name)
      const found = candidates.find(name => name.kind === "CANONICAL") ?? candidates[0] ?? null
      return cors({ resolution: found ? {
        id: found.id, name: found.name, matched: found.matched,
        kind: found.kind, lang: found.lang, status: found.status,
      } : null, source: { record: "canonical-fold", atSeq: state.seq } })
    }

    const names = [...entryActs, ...labelActs]
      .sort((a, b) => a.filedSeq - b.filedSeq || a.id.localeCompare(b.id))
      .map(act => publicName(act.id))
      .filter((name): name is NonNullable<typeof name> => !!name)
      .map(({ matched, ...name }) => ({ ...name, name: matched }))
      .filter(name => !needle || name.norm.includes(needle))

    return cors({ count: names.length, names, source: { record: "canonical-fold", atSeq: state.seq, asOf: state.ts } })
  } catch (error) {
    return cors({
      error: `name projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold", recordSeq: state.seq,
    }, 503)
  }
}
