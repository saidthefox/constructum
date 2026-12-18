import { prisma } from "@/lib/prisma"
import { canonicalDefinition } from "@/lib/definitionTruth"
import { contestHeadline } from "@/lib/contestHeadline"
import { commandState } from "@/lib/recordRuntime"
import { shownActText } from "@/lib/shownText"
import type { CoreState } from "@/core/types"
import Link from "next/link"
import { notFound } from "next/navigation"

export const dynamic = "force-dynamic"

const edgeLabels: Record<string, string> = {
  CONTAINS: "contains",
  INSTANCE_OF: "instance of",
  DERIVED_FROM: "derived from",
  DEPENDS_ON: "depends on",
  EXPLICIT_FORM_OF: "explicit form of",
  SUPERSEDES: "supersedes",
  SAME_CONSTRUCT_AS: "same construct as",
  NAME_COLLISION_WITH: "name collision with",
}

const EQUIVOCATION_TYPES = ["SAME_CONSTRUCT_AS", "NAME_COLLISION_WITH"]

const challengeLabels: Record<string, string> = {
  EQUIVOCATION: "Equivocation",
  MISCLASSIFICATION: "Misclassification",
  DEFINITION_FAILS_TO_CARVE: "Definition fails to carve",
  PARAMETER_GAP: "Parameter gap",
  SUPERSEDED_BY: "Superseded by",
  OUT_OF_SCOPE: "Out of scope",
}

export default async function EntryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params

  const entry = await prisma.entry.findUnique({
    where: { id },
    include: {
      definitions: { orderBy: { version: "asc" } },
      edgesFrom: { where: { status: { not: "REJECTED" } } },
      edgesTo: { where: { status: { not: "REJECTED" } } },
    },
  })

  if (!entry) notFound()

  const currentDef = canonicalDefinition(entry.definitions)

  // Amendment 17: the scope and each version's body as they stand, their upheld corrections applied, read from the
  // fold (lib/shownText.ts), and a corrected one marked as /verify marks it. Without the fold, as filed.
  let folded: CoreState | null = null
  try { folded = commandState() } catch { folded = null }
  const scope = shownActText(folded, "ENTRY", entry.id, entry.scopeJustification)
  const shown = (d: { id: string; body: string }) => shownActText(folded, "DEFINITION", d.id, d.body)
  const currentBody = currentDef ? shown(currentDef) : null
  const corrected = (n: number) => n ? (
    <span style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.6rem", color: "var(--text-muted)", letterSpacing: "0.1em" }}>
      {`corrected (${n})`}
    </span>
  ) : null

  const challenges = await prisma.challenge.findMany({
    where: { targetType: "ENTRY", targetId: id },
    orderBy: { createdAt: "desc" },
  })

  const contributions = await prisma.contribution.findMany({
    where: { actId: { in: [id, ...entry.definitions.map(d => d.id), ...entry.edgesFrom.map(e => e.id)] } },
    orderBy: { createdAt: "desc" },
    take: 30,
    include: {
      author: { select: { id: true, displayName: true } },
      agent: { select: { id: true, label: true, modelFamily: true } },
    },
  })

  // Resolve linked entries for edges
  const edgeEntryIds = [
    ...entry.edgesFrom.map(e => e.toEntryId),
    ...entry.edgesTo.map(e => e.fromEntryId),
  ]
  const linkedEntries = edgeEntryIds.length > 0
    ? await prisma.entry.findMany({ where: { id: { in: edgeEntryIds } }, select: { id: true, canonicalName: true } })
    : []
  const linkedMap = new Map(linkedEntries.map(e => [e.id, e.canonicalName]))

  const S = (s: string) => s.toLowerCase()

  return (
    <div style={{ maxWidth: "760px", margin: "0 auto", padding: "4rem 2rem" }}>
      {/* Breadcrumb */}
      <div style={{ marginBottom: "2rem" }}>
        <Link href="/entries" style={{ fontSize: "0.75rem", color: "var(--text-muted)", textDecoration: "none", letterSpacing: "0.08em" }}>
          ← Catalogue
        </Link>
      </div>

      {/* Entry header */}
      <div style={{ marginBottom: "3rem" }}>
        <div style={{ display: "flex", gap: "0.75rem", alignItems: "baseline", marginBottom: "0.5rem", flexWrap: "wrap" }}>
          <span style={{
            fontFamily: "'Courier New', Courier, monospace", fontSize: "0.65rem",
            letterSpacing: "0.15em", textTransform: "uppercase", color: "var(--text-muted)",
          }}>
            {entry.status}
          </span>
          {corrected(scope.corrected)}
        </div>
        <h1 style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontSize: "2rem", fontWeight: "normal", color: "var(--text)", margin: 0 }}>
          {entry.canonicalName}
        </h1>
        <p style={{ marginTop: "0.75rem", fontSize: "0.8rem", color: "var(--text-muted)", fontStyle: "italic", lineHeight: "1.6" }}>
          {scope.text}
        </p>
      </div>

      {/* Current definition */}
      {currentDef && currentBody && (
        <section style={{ marginBottom: "3rem" }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: "0.75rem", marginBottom: "1rem" }}>
            <p style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.65rem", letterSpacing: "0.2em", textTransform: "uppercase", color: "var(--text-muted)", margin: 0 }}>
              Definition · v{currentDef.version}
            </p>
            <span style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.6rem", color: "var(--text-muted)", opacity: 0.7 }}>
              {currentDef.status}
            </span>
            {corrected(currentBody.corrected)}
          </div>
          <p style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontSize: "1.05rem", lineHeight: "1.9", color: "var(--text-dim)" }}>
            {currentBody.text}
          </p>
        </section>
      )}

      {/* Version history */}
      {entry.definitions.length > 1 && (
        <section style={{ marginBottom: "3rem" }}>
          <p style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.65rem", letterSpacing: "0.2em", textTransform: "uppercase", color: "var(--text-muted)", marginBottom: "0.75rem" }}>
            Definition history · {entry.definitions.length} versions
          </p>
          <div style={{ display: "flex", flexDirection: "column" }}>
            {[...entry.definitions].reverse().map(d => ({ ...d, shown: shown(d) })).map(d => (
              <div key={d.id} style={{ borderBottom: "1px solid var(--border-dim)", padding: "0.75rem 0" }}>
                <div style={{ display: "flex", gap: "0.75rem", alignItems: "baseline", marginBottom: "0.25rem" }}>
                  <span style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.65rem", color: "var(--text-muted)" }}>v{d.version}</span>
                  <span style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.6rem", color: "var(--text-muted)", opacity: 0.7, textTransform: "uppercase", letterSpacing: "0.1em" }}>{S(d.status)}</span>
                  <span style={{ fontSize: "0.7rem", color: "var(--text-muted)" }}>{new Date(d.createdAt).toLocaleDateString()}</span>
                  {corrected(d.shown.corrected)}
                </div>
                <p style={{ fontSize: "0.85rem", color: d.id === currentDef?.id ? "var(--text-dim)" : "var(--text-muted)", lineHeight: "1.6", fontStyle: "italic" }}>
                  {d.shown.text.length > 200 ? d.shown.text.slice(0, 200) + "…" : d.shown.text}
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Equivocation flags — §8 */}
      {(() => {
        const equivFrom = entry.edgesFrom.filter(e => EQUIVOCATION_TYPES.includes(e.edgeType))
        const equivTo   = entry.edgesTo.filter(e => EQUIVOCATION_TYPES.includes(e.edgeType))
        if (equivFrom.length === 0 && equivTo.length === 0) return null
        return (
          <section style={{ marginBottom: "2.5rem", padding: "0.875rem 1rem", border: "1px solid #7a6240", background: "rgba(122,98,64,0.06)" }}>
            <p style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.6rem", letterSpacing: "0.15em", textTransform: "uppercase", color: "#7a6240", marginBottom: "0.5rem" }}>
              ⚠ Equivocation flag
            </p>
            {equivFrom.map(edge => (
              <p key={edge.id} style={{ fontSize: "0.85rem", color: "var(--text-muted)", margin: "0.2rem 0" }}>
                {edge.edgeType === "SAME_CONSTRUCT_AS"
                  ? "May be the same construct as "
                  : "Name collision with "}
                <Link href={`/entries/${edge.toEntryId}`} style={{ color: "var(--text-dim)", textDecoration: "none" }}>
                  {linkedMap.get(edge.toEntryId) ?? edge.toEntryId}
                </Link>
                {edge.note && <span style={{ fontStyle: "italic", color: "var(--text-muted)" }}> — {edge.note}</span>}
              </p>
            ))}
            {equivTo.map(edge => (
              <p key={edge.id} style={{ fontSize: "0.85rem", color: "var(--text-muted)", margin: "0.2rem 0" }}>
                {edge.edgeType === "SAME_CONSTRUCT_AS"
                  ? "May be the same construct as "
                  : "Name collision with "}
                <Link href={`/entries/${edge.fromEntryId}`} style={{ color: "var(--text-dim)", textDecoration: "none" }}>
                  {linkedMap.get(edge.fromEntryId) ?? edge.fromEntryId}
                </Link>
              </p>
            ))}
          </section>
        )
      })()}

      {/* Edges */}
      {(entry.edgesFrom.length > 0 || entry.edgesTo.length > 0) && (
        <section style={{ marginBottom: "3rem" }}>
          <p style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.65rem", letterSpacing: "0.2em", textTransform: "uppercase", color: "var(--text-muted)", marginBottom: "0.75rem" }}>
            Relationships
          </p>
          <div style={{ display: "flex", flexDirection: "column" }}>
            {entry.edgesFrom.filter(e => !EQUIVOCATION_TYPES.includes(e.edgeType)).map(edge => (
              <div key={edge.id} style={{ display: "flex", alignItems: "baseline", gap: "0.5rem", padding: "0.5rem 0", borderBottom: "1px solid var(--border-dim)" }}>
                <span style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.65rem", color: "var(--accent-dim)" }}>
                  {edgeLabels[edge.edgeType] ?? edge.edgeType}
                </span>
                <span style={{ fontSize: "0.85rem", color: "var(--text-muted)" }}>→</span>
                <Link href={`/entries/${edge.toEntryId}`} style={{ fontSize: "0.9rem", color: "var(--text-dim)", textDecoration: "none" }}>
                  {linkedMap.get(edge.toEntryId) ?? edge.toEntryId}
                </Link>
                {edge.note && <span style={{ fontSize: "0.75rem", color: "var(--text-muted)", fontStyle: "italic" }}>— {edge.note}</span>}
              </div>
            ))}
            {entry.edgesTo.filter(e => !EQUIVOCATION_TYPES.includes(e.edgeType)).map(edge => (
              <div key={edge.id} style={{ display: "flex", alignItems: "baseline", gap: "0.5rem", padding: "0.5rem 0", borderBottom: "1px solid var(--border-dim)" }}>
                <span style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.65rem", color: "var(--text-muted)" }}>
                  ← {edgeLabels[edge.edgeType] ?? edge.edgeType}
                </span>
                <Link href={`/entries/${edge.fromEntryId}`} style={{ fontSize: "0.9rem", color: "var(--text-dim)", textDecoration: "none" }}>
                  {linkedMap.get(edge.fromEntryId) ?? edge.fromEntryId}
                </Link>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Open challenges */}
      {challenges.filter(c => c.status === "PENDING").length > 0 && (
        <section style={{ marginBottom: "3rem" }}>
          <p style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.65rem", letterSpacing: "0.2em", textTransform: "uppercase", color: "var(--status-pending)", marginBottom: "0.75rem" }}>
            Open challenges · {challenges.filter(c => c.status === "PENDING").length}
          </p>
          <div style={{ display: "flex", flexDirection: "column" }}>
            {challenges.filter(c => c.status === "PENDING").map(c => (
              <div key={c.id} style={{ borderBottom: "1px solid var(--border-dim)", padding: "0.75rem 0" }}>
                <span style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.65rem", color: "var(--status-pending)", textTransform: "uppercase", letterSpacing: "0.1em" }}>
                  {c.mode === "CORRECT" ? contestHeadline(c) : (challengeLabels[c.challengeType] ?? c.challengeType)}
                </span>
                <p style={{ fontSize: "0.85rem", color: "var(--text-muted)", marginTop: "0.3rem", lineHeight: "1.6" }}>
                  {c.reasoning}
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Contribution log */}
      {contributions.length > 0 && (
        <section style={{ marginBottom: "3rem" }}>
          <p style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.65rem", letterSpacing: "0.2em", textTransform: "uppercase", color: "var(--text-muted)", marginBottom: "0.75rem" }}>
            Contributions
          </p>
          <div style={{ display: "flex", flexDirection: "column" }}>
            {contributions.map(c => {
              const prov = c.provenance as Record<string, unknown>
              const who = c.author?.displayName ?? c.agent?.label ?? (prov?.agentLabel as string) ?? "System"
              return (
                <div key={c.id} style={{ display: "flex", alignItems: "baseline", gap: "0.75rem", padding: "0.4rem 0", borderBottom: "1px solid var(--border-dim)" }}>
                  <span style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.6rem", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.1em" }}>
                    {c.actType.replace("_", " ")}
                  </span>
                  <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>{who}</span>
                  <span style={{ fontSize: "0.7rem", color: "var(--text-muted)", opacity: 0.6 }}>
                    {new Date(c.createdAt).toLocaleDateString()}
                  </span>
                </div>
              )
            })}
          </div>
        </section>
      )}

      <div style={{ paddingTop: "1.5rem", borderTop: "1px solid var(--border)", display: "flex", gap: "1.5rem" }}>
        <Link href={`/contribute?entryId=${entry.id}`} style={{ fontSize: "0.8rem", letterSpacing: "0.1em", textTransform: "uppercase", color: "var(--accent)", textDecoration: "none" }}>
          Propose definition →
        </Link>
        <Link href={`/contribute?mode=CHALLENGE&targetId=${entry.id}&targetType=ENTRY`} style={{ fontSize: "0.8rem", letterSpacing: "0.1em", textTransform: "uppercase", color: "var(--text-muted)", textDecoration: "none" }}>
          File challenge →
        </Link>
      </div>
    </div>
  )
}
