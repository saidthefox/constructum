import { prisma } from "@/lib/prisma"
import { canonicalDefinition } from "@/lib/definitionTruth"
import { commandState } from "@/lib/recordRuntime"
import { shownActText } from "@/lib/shownText"
import type { CoreState } from "@/core/types"
import Link from "next/link"

export const dynamic = "force-dynamic"

const statusColor: Record<string, string> = {
  PROVISIONAL: "var(--text-muted)",
  PENDING: "var(--status-pending)",
  ACCEPTED: "var(--status-accepted)",
  SUPERSEDED: "var(--accent-dim)",
  REJECTED: "var(--status-rejected)",
}

export default async function EntriesPage() {
  const entries = await prisma.entry.findMany({
    where: { status: { not: "REJECTED" } },
    orderBy: { createdAt: "desc" },
    take: 200,
    include: {
      definitions: {
        where: { status: { in: ["ACCEPTED", "PROVISIONAL"] } },
        orderBy: [{ version: "desc" }, { createdAt: "desc" }],
      },
    },
  })
  // Amendment 17: a carving's excerpt as it stands, its upheld corrections applied, read from the fold
  // (lib/shownText.ts), and a corrected one marked as /verify marks it. Without the fold, as filed.
  let folded: CoreState | null = null
  try { folded = commandState() } catch { folded = null }

  return (
    <div style={{ maxWidth: "800px", margin: "0 auto", padding: "4rem 2rem" }}>
      <div style={{ marginBottom: "3rem" }}>
        <p style={{
          fontFamily: "'Courier New', Courier, monospace", fontSize: "0.7rem",
          letterSpacing: "0.2em", textTransform: "uppercase",
          color: "var(--text-muted)", marginBottom: "0.5rem",
        }}>
          Catalogue · {entries.length} entries
        </p>
        <h1 style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontSize: "1.75rem", fontWeight: "normal", color: "var(--text)" }}>
          All Entries
        </h1>
      </div>

      <div style={{ display: "flex", flexDirection: "column" }}>
        {entries.map(entry => {
          const def = canonicalDefinition(entry.definitions)
          const shown = def ? shownActText(folded, "DEFINITION", def.id, def.body) : null
          return (
            <div key={entry.id} style={{ borderBottom: "1px solid var(--border-dim)", padding: "1.25rem 0" }}>
              <div style={{ display: "flex", alignItems: "baseline", gap: "0.75rem", marginBottom: "0.3rem" }}>
                <span style={{
                  fontFamily: "'Courier New', Courier, monospace", fontSize: "0.65rem",
                  letterSpacing: "0.12em", textTransform: "uppercase",
                  color: statusColor[entry.status] ?? "var(--text-muted)",
                }}>
                  {entry.status}
                </span>
                {shown?.corrected ? (
                  <span style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.6rem", letterSpacing: "0.1em", color: "var(--text-muted)" }}>
                    {`corrected (${shown.corrected})`}
                  </span>
                ) : null}
              </div>
              <Link href={`/entries/${entry.id}`} style={{ textDecoration: "none" }}>
                <h3 style={{
                  fontFamily: "Georgia, 'Times New Roman', serif", fontSize: "1rem",
                  fontWeight: "normal", color: "var(--text)", margin: "0.2rem 0",
                }}>
                  {entry.canonicalName}
                </h3>
              </Link>
              {shown && (
                <p style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "0.2rem", lineHeight: "1.5", fontStyle: "italic" }}>
                  {shown.text.length > 140 ? shown.text.slice(0, 140) + "…" : shown.text}
                </p>
              )}
            </div>
          )
        })}
      </div>

      {entries.length === 0 && (
        <div style={{ border: "1px solid var(--border)", padding: "3rem", textAlign: "center" }}>
          <p style={{ color: "var(--text-muted)", fontStyle: "italic", marginBottom: "1.5rem" }}>No entries recorded.</p>
          <Link href="/contribute" style={{
            fontSize: "0.8rem", letterSpacing: "0.1em", textTransform: "uppercase",
            color: "var(--accent)", border: "1px solid var(--accent-dim)",
            padding: "0.5rem 1.25rem", textDecoration: "none",
          }}>
            Propose an Entry
          </Link>
        </div>
      )}
    </div>
  )
}
