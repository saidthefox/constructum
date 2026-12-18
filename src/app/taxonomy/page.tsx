import { prisma } from "@/lib/prisma"
import { canonicalDefinition } from "@/lib/definitionTruth"
import { commandState } from "@/lib/recordRuntime"
import { shownActText } from "@/lib/shownText"
import type { CoreState } from "@/core/types"
import Link from "next/link"

export const dynamic = "force-dynamic"

export default async function TaxonomyPage() {
  // 2026-10-15 (keeper): the retired classification facets are no longer shown or read here; their
  // rows stay in PostgreSQL as history.
  const entries = await prisma.entry.findMany({
    where: { status: { in: ["PROVISIONAL", "PENDING", "ACCEPTED"] } },
    orderBy: { createdAt: "asc" },
    include: {
      definitions: {
        where: { status: { in: ["ACCEPTED", "PROVISIONAL"] } },
        orderBy: [{ version: "desc" }, { createdAt: "desc" }],
      },
      edgesFrom: { where: { status: { not: "REJECTED" } } },
    },
  })

  // Amendment 17: a carving's excerpt as it stands, its upheld corrections applied, read from the fold
  // (lib/shownText.ts), and a corrected one marked as /verify marks it. Without the fold, as filed.
  let folded: CoreState | null = null
  try { folded = commandState() } catch { folded = null }

  // Build CONTAINS spanning tree for the default view
  const containsEdges = entries.flatMap(e =>
    e.edgesFrom
      .filter(edge => edge.edgeType === "CONTAINS")
      .map(edge => ({ from: edge.fromEntryId, to: edge.toEntryId }))
  )
  const childIds = new Set(containsEdges.map(e => e.to))
  const roots = entries.filter(e => !childIds.has(e.id))
  const childMap = new Map<string, typeof entries>()
  for (const edge of containsEdges) {
    if (!childMap.has(edge.from)) childMap.set(edge.from, [])
    const child = entries.find(e => e.id === edge.to)
    if (child) childMap.get(edge.from)!.push(child)
  }

  type E = typeof entries[0]
  function renderNode(entry: E, depth: number): React.ReactNode {
    const def = canonicalDefinition(entry.definitions)
    const shown = def ? shownActText(folded, "DEFINITION", def.id, def.body) : null
    const children = childMap.get(entry.id) ?? []
    return (
      <div key={entry.id} style={{ marginLeft: depth > 0 ? "1.5rem" : 0 }}>
        <div style={{
          display: "flex", alignItems: "baseline", gap: "0.75rem",
          padding: "0.6rem 0", borderBottom: "1px solid var(--border-dim)",
        }}>
          <span style={{
            fontFamily: "'Courier New', Courier, monospace", fontSize: "0.65rem",
            color: "var(--text-muted)", width: "14px", flexShrink: 0, userSelect: "none" as const,
          }}>
            {depth === 0 ? "◆" : children.length > 0 ? "▸" : "·"}
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <Link href={`/entries/${entry.id}`} style={{
              fontFamily: "Georgia, 'Times New Roman', serif",
              fontSize: depth === 0 ? "1.05rem" : "0.95rem",
              color: depth === 0 ? "var(--text)" : "var(--text-dim)",
              textDecoration: "none",
            }}>
              {entry.canonicalName}
            </Link>
            <span style={{
              marginLeft: "0.6rem",
              fontSize: "0.65rem",
              color: `var(--status-${entry.status === "ACCEPTED" ? "accepted" : "pending"})`,
              fontFamily: "'Courier New', Courier, monospace",
              textTransform: "uppercase" as const,
              letterSpacing: "0.1em",
            }}>
              {entry.status}
            </span>
            {shown?.corrected ? (
              <span style={{
                marginLeft: "0.6rem",
                fontSize: "0.6rem",
                color: "var(--text-muted)",
                fontFamily: "'Courier New', Courier, monospace",
                letterSpacing: "0.1em",
              }}>
                {`corrected (${shown.corrected})`}
              </span>
            ) : null}
            {shown && (
              <p style={{
                fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "0.2rem",
                fontStyle: "italic", lineHeight: "1.5",
                overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" as const,
              }}>
                {shown.text.length > 120 ? shown.text.slice(0, 120) + "…" : shown.text}
              </p>
            )}
          </div>
        </div>
        {children.map(child => renderNode(child, depth + 1))}
      </div>
    )
  }

  return (
    <div style={{ maxWidth: "900px", margin: "0 auto", padding: "4rem 2rem" }}>
      <div style={{ marginBottom: "3rem" }}>
        <p style={{
          fontFamily: "'Courier New', Courier, monospace", fontSize: "0.7rem",
          letterSpacing: "0.2em", textTransform: "uppercase",
          color: "var(--text-muted)", marginBottom: "0.5rem",
        }}>
          Graph · CONTAINS view
        </p>
        <h1 style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontSize: "1.75rem", fontWeight: "normal", color: "var(--text)" }}>
          The Taxonomy
        </h1>
        <p style={{ marginTop: "0.75rem", fontSize: "0.875rem", color: "var(--text-muted)", lineHeight: "1.7" }}>
          The substrate is a typed graph. This view renders the{" "}
          <span style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.8em" }}>CONTAINS</span>{" "}
          spanning subset as a tree.
        </p>
      </div>

      {entries.length === 0 ? (
        <div style={{ border: "1px solid var(--border)", padding: "3rem", textAlign: "center" }}>
          <p style={{ color: "var(--text-muted)", fontStyle: "italic", marginBottom: "1.5rem" }}>
            The taxonomy has not yet been established.
          </p>
          <Link href="/contribute" style={{
            fontSize: "0.8rem", letterSpacing: "0.1em", textTransform: "uppercase",
            color: "var(--accent)", border: "1px solid var(--accent-dim)",
            padding: "0.5rem 1.25rem", textDecoration: "none",
          }}>
            Propose the First Entry
          </Link>
        </div>
      ) : (
        <div style={{ border: "1px solid var(--border)", padding: "1.5rem 2rem" }}>
          {roots.map(r => renderNode(r, 0))}
          {/* Unparented entries (not in CONTAINS tree) */}
          {entries.filter(e => childIds.has(e.id) === false && !roots.find(r => r.id === e.id) && childMap.size === 0).map(e => renderNode(e, 0))}
        </div>
      )}

      <div style={{ marginTop: "2rem", display: "flex", gap: "1.5rem", paddingTop: "1.5rem", borderTop: "1px solid var(--border)" }}>
        <Link href="/entries" style={{ fontSize: "0.8rem", letterSpacing: "0.1em", textTransform: "uppercase", color: "var(--text-muted)", textDecoration: "none" }}>
          All entries →
        </Link>
        <Link href="/stream" style={{ fontSize: "0.8rem", letterSpacing: "0.1em", textTransform: "uppercase", color: "var(--text-muted)", textDecoration: "none" }}>
          Live stream →
        </Link>
      </div>
    </div>
  )
}
