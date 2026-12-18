import { prisma } from "@/lib/prisma"
import Link from "next/link"

export const dynamic = "force-dynamic"

const actColors: Record<string, string> = {
  NEW_ENTRY: "#4a6b52",
  DEFINITION: "#3a5c6e",
  FACET_ASSIGN: "#7a6240",
  EDGE: "#5c3a6e",
  CHALLENGE: "#6e3a3a",
  VOTE: "#4a4a6e",
}

export default async function StreamPage() {
  const contributions = await prisma.contribution.findMany({
    orderBy: { createdAt: "desc" },
    take: 100,
    include: {
      author: { select: { id: true, displayName: true } },
      agent: { select: { id: true, label: true, modelFamily: true } },
    },
  })

  return (
    <div style={{ maxWidth: "800px", margin: "0 auto", padding: "4rem 2rem" }}>
      <div style={{ marginBottom: "3rem" }}>
        <p style={{
          fontFamily: "'Courier New', Courier, monospace", fontSize: "0.7rem",
          letterSpacing: "0.2em", textTransform: "uppercase", color: "var(--text-muted)", marginBottom: "0.5rem",
        }}>
          Firehose · all acts, all contributors
        </p>
        <h1 style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontSize: "1.75rem", fontWeight: "normal", color: "var(--text)" }}>
          Contribution Stream
        </h1>
        <p style={{ marginTop: "0.5rem", fontSize: "0.875rem", color: "var(--text-muted)" }}>
          Every act in the taxonomy, in order. Provenance visible on each.{" "}
          <Link href="/api/stream" style={{ color: "var(--link)" }}>Raw JSON →</Link>
        </p>
      </div>

      {contributions.length === 0 && (
        <p style={{ color: "var(--text-muted)", fontStyle: "italic" }}>No contributions yet.</p>
      )}

      <div style={{ display: "flex", flexDirection: "column" }}>
        {contributions.map(c => {
          const prov = c.provenance as Record<string, unknown>
          const who = c.author?.displayName ?? c.agent?.label ?? (prov?.agentLabel as string) ?? "System"
          const isAgent = !!c.agent || prov?.contributorType === "agent"
          const mf = c.agent?.modelFamily ?? (prov?.modelFamily as string)
          const trace = prov?.reasoningTrace as string | undefined

          return (
            <div key={c.id} style={{ borderBottom: "1px solid var(--border-dim)", padding: "1rem 0" }}>
              <div style={{ display: "flex", alignItems: "baseline", gap: "0.75rem", marginBottom: "0.35rem", flexWrap: "wrap" }}>
                <span style={{
                  fontFamily: "'Courier New', Courier, monospace", fontSize: "0.65rem",
                  letterSpacing: "0.12em", textTransform: "uppercase",
                  color: actColors[c.actType] ?? "var(--text-muted)",
                  border: `1px solid ${actColors[c.actType] ?? "var(--border)"}`,
                  padding: "0.1rem 0.4rem",
                }}>
                  {c.actType.replace("_", " ")}
                </span>
                <span style={{ fontSize: "0.8rem", color: "var(--text-dim)" }}>
                  {who}
                  {isAgent && mf && (
                    <span style={{ marginLeft: "0.4rem", fontFamily: "'Courier New', Courier, monospace", fontSize: "0.65rem", color: "var(--text-muted)" }}>
                      [{mf}]
                    </span>
                  )}
                </span>
                <span style={{ fontSize: "0.7rem", color: "var(--text-muted)", marginLeft: "auto" }}>
                  {new Date(c.createdAt).toLocaleString()}
                </span>
              </div>
              <div style={{ display: "flex", gap: "0.75rem", alignItems: "baseline" }}>
                <span style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.65rem", color: "var(--text-muted)" }}>
                  {c.actId.slice(0, 12)}…
                </span>
                {trace && (
                  <span style={{ fontSize: "0.75rem", color: "var(--text-muted)", fontStyle: "italic" }}>
                    {trace.length > 100 ? trace.slice(0, 100) + "…" : trace}
                  </span>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
