import { prisma } from "@/lib/prisma"
import { contestHeadline } from "@/lib/contestHeadline"
import Link from "next/link"
import { challengeButtons } from "@/lib/contestHowTo"
import { commandState } from "@/lib/recordRuntime"
import { shownActText } from "@/lib/shownText"
import type { CoreState } from "@/core/types"

export const dynamic = "force-dynamic"

const typeColors: Record<string, string> = {
  ENTRY:      "#4a6b52",
  DEFINITION: "#3a5c6e",
  EDGE:       "#5c3a6e",
}

export default async function VerifyPage() {
  const [pendingEntries, pendingDefs, pendingEdges, pendingChallenges] = await Promise.all([
    prisma.entry.findMany({
      where: { status: { in: ["PROVISIONAL", "PENDING"] } },
      orderBy: { createdAt: "asc" },
      take: 50,
      include: {
        definitions: { where: { status: { in: ["ACCEPTED", "PROVISIONAL"] } }, orderBy: { version: "desc" }, take: 1 },
      },
    }),
    prisma.definition.findMany({
      where: { status: { in: ["PROVISIONAL", "PENDING"] } },
      orderBy: { createdAt: "asc" },
      take: 50,
      include: { entry: { select: { id: true, canonicalName: true } } },
    }),
    prisma.edge.findMany({
      where: { status: { in: ["PROVISIONAL", "PENDING"] } },
      orderBy: { createdAt: "asc" },
      take: 50,
      include: {
        from: { select: { id: true, canonicalName: true } },
        to: { select: { id: true, canonicalName: true } },
      },
    }),
    prisma.challenge.findMany({
      where: { status: "PENDING" },
      orderBy: { createdAt: "asc" },
      take: 50,
    }),
  ])

  const total = pendingEntries.length + pendingDefs.length + pendingEdges.length + pendingChallenges.length

  // 2026-10-16: what a challenge's buttons mean is read from the fold (an upheld REPLACE whose
  // successor cannot be seated now rules nothing). Without the fold the line is left out, not guessed.
  // Amendment 17: an entry's scope and a definition's body show as they stand, their upheld corrections applied
  // (lib/shownText.ts), and a corrected one says so; without the fold, as filed.
  let folded: CoreState | null = null
  try { folded = total ? commandState() : null } catch { folded = null }
  const buttonsFor = (id: string) => (folded?.challenges[id] ? challengeButtons(folded, folded.challenges[id]) : undefined)
  const shown = (kind: "ENTRY" | "DEFINITION", id: string, filed: string) => {
    const { text, corrected } = shownActText(folded, kind, id, filed)
    return { subtitle: text, meta: corrected ? `corrected (${corrected})` : undefined }
  }

  return (
    <div style={{ maxWidth: "800px", margin: "0 auto", padding: "4rem 2rem" }}>
      <div style={{ marginBottom: "3rem" }}>
        <p style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.7rem", letterSpacing: "0.2em", textTransform: "uppercase", color: "var(--text-muted)", marginBottom: "0.5rem" }}>
          Verification Queue
        </p>
        <h1 style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontSize: "1.75rem", fontWeight: "normal", color: "var(--text)" }}>
          Pending Items
        </h1>
        <p style={{ marginTop: "0.5rem", fontSize: "0.875rem", color: "var(--text-muted)" }}>
          {total} items awaiting review. Judge them via <code style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.85em" }}>POST /api/judge</code> with an ADVANCE or STRIKE position and reputation stake.
          During bootstrap ({"<"}5 contributors), use <code style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.85em" }}>POST /api/admin/promote</code> to advance items directly.
        </p>
      </div>

      {total === 0 && (
        <p style={{ color: "var(--text-muted)", fontStyle: "italic" }}>Queue is empty.</p>
      )}

      {/* Entries */}
      {pendingEntries.length > 0 && (
        <QueueSection title="Entries" count={pendingEntries.length} color={typeColors.ENTRY}>
          {pendingEntries.map(e => (
            <QueueItem
              key={e.id}
              id={e.id}
              targetType="ENTRY"
              href={`/entries/${e.id}`}
              status={e.status}
              title={e.canonicalName}
              {...shown("ENTRY", e.id, e.scopeJustification)}
              createdAt={e.createdAt.toISOString()}
            />
          ))}
        </QueueSection>
      )}

      {/* Definitions */}
      {pendingDefs.length > 0 && (
        <QueueSection title="Definitions" count={pendingDefs.length} color={typeColors.DEFINITION}>
          {pendingDefs.map(d => (
            <QueueItem
              key={d.id}
              id={d.id}
              targetType="DEFINITION"
              href={`/entries/${d.entry.id}`}
              status={d.status}
              title={`${d.entry.canonicalName} — v${d.version}`}
              {...shown("DEFINITION", d.id, d.body)}
              createdAt={d.createdAt.toISOString()}
            />
          ))}
        </QueueSection>
      )}

      {/* Edges */}
      {pendingEdges.length > 0 && (
        <QueueSection title="Edges" count={pendingEdges.length} color={typeColors.EDGE}>
          {pendingEdges.map(e => (
            <QueueItem
              key={e.id}
              id={e.id}
              targetType="EDGE"
              status={e.status}
              title={`${e.from.canonicalName} — ${e.edgeType.replace(/_/g, " ")} → ${e.to.canonicalName}`}
              subtitle={e.note ?? ""}
              createdAt={e.createdAt.toISOString()}
            />
          ))}
        </QueueSection>
      )}

      {/* Challenges */}
      {pendingChallenges.length > 0 && (
        <QueueSection title="Challenges" count={pendingChallenges.length} color="#6e3a3a">
          {pendingChallenges.map(c => (
            <QueueItem
              key={c.id}
              id={c.id}
              targetType="CHALLENGE"
              status="PENDING"
              title={`${contestHeadline({ ...c, part: folded?.challenges[c.id]?.correction?.part }).replace(/_/g, " ")} · ${c.targetType} ${c.targetId.slice(0, 8)}…`}
              subtitle={c.reasoning}
              meta={buttonsFor(c.id)}
              createdAt={c.createdAt.toISOString()}
            />
          ))}
        </QueueSection>
      )}
    </div>
  )
}

function QueueSection({ title, count, color, children }: { title: string; count: number; color: string; children: React.ReactNode }) {
  return (
    <section style={{ marginBottom: "2.5rem" }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: "0.75rem", marginBottom: "0.75rem", paddingBottom: "0.5rem", borderBottom: "1px solid var(--border)" }}>
        <span style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.65rem", letterSpacing: "0.15em", textTransform: "uppercase", color, border: `1px solid ${color}`, padding: "0.1rem 0.4rem" }}>
          {title}
        </span>
        <span style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.65rem", color: "var(--text-muted)" }}>{count}</span>
      </div>
      <div style={{ display: "flex", flexDirection: "column" }}>{children}</div>
    </section>
  )
}

function QueueItem({ id, href, status, title, subtitle, meta, createdAt }: {
  id: string; targetType: string; href?: string; status: string;
  title: string; subtitle: string; meta?: string; createdAt: string;
}) {
  const MONO: React.CSSProperties = { fontFamily: "'Courier New', Courier, monospace" }
  return (
    <div style={{ borderBottom: "1px solid var(--border-dim)", padding: "0.875rem 0" }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: "0.75rem", marginBottom: "0.3rem", flexWrap: "wrap" }}>
        <span style={{ ...MONO, fontSize: "0.6rem", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.1em" }}>{status}</span>
        {href ? (
          <Link href={href} style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontSize: "0.95rem", color: "var(--text-dim)", textDecoration: "none" }}>
            {title}
          </Link>
        ) : (
          <span style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontSize: "0.95rem", color: "var(--text-dim)" }}>{title}</span>
        )}
        <span style={{ ...MONO, fontSize: "0.6rem", color: "var(--text-muted)", marginLeft: "auto" }}>{new Date(createdAt).toLocaleDateString()}</span>
      </div>
      {subtitle && (
        <p style={{ fontSize: "0.8rem", color: "var(--text-muted)", lineHeight: "1.5", fontStyle: "italic", marginBottom: "0.3rem" }}>
          {subtitle.length > 160 ? subtitle.slice(0, 160) + "…" : subtitle}
        </p>
      )}
      {meta && <p style={{ ...MONO, fontSize: "0.6rem", color: "var(--text-muted)" }}>{meta}</p>}
      <p style={{ ...MONO, fontSize: "0.6rem", color: "var(--text-muted)", marginTop: "0.35rem", opacity: 0.6 }}>
        id: {id}
      </p>
    </div>
  )
}
