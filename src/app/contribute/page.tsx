"use client"

import { useState, useEffect } from "react"
import { newCommandKey } from "@/lib/commandKey"
import { useRouter, useSearchParams } from "next/navigation"
import { Suspense } from "react"

type Act = "ENTRY" | "DEFINITION" | "EDGE" | "CHALLENGE"
const ACTS: Act[] = ["ENTRY", "DEFINITION", "EDGE", "CHALLENGE"]

interface GraphState {
  hasEntries: boolean
  entryCount: number
}

function FieldGroup({ label, required, children }: { label: string; required?: boolean; children: React.ReactNode }) {
  return (
    <div style={{ marginBottom: "1.5rem" }}>
      <label style={{
        display: "block", fontFamily: "'Courier New', Courier, monospace",
        fontSize: "0.65rem", letterSpacing: "0.15em", textTransform: "uppercase",
        color: "var(--text-muted)", marginBottom: "0.5rem",
      }}>
        {label}{required && <span style={{ color: "var(--status-pending)", marginLeft: "0.25rem" }}>*</span>}
      </label>
      {children}
    </div>
  )
}

function TI({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return <input type="text" value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} style={{ width: "100%" }} />
}
function TA({ value, onChange, placeholder, rows = 4 }: { value: string; onChange: (v: string) => void; placeholder?: string; rows?: number }) {
  return <textarea value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} rows={rows} style={{ width: "100%", resize: "vertical" }} />
}

function ContributeInner() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const requestedMode = searchParams.get("mode")?.toUpperCase()
  const initialMode = ACTS.includes(requestedMode as Act) ? requestedMode as Act : null
  const initialEntryId = searchParams.get("entryId") ?? ""
  const initialTargetId = searchParams.get("targetId") ?? ""
  const initialTargetType = searchParams.get("targetType") ?? "ENTRY"

  const [act, setAct] = useState<Act | null>(initialMode)
  const [graphState, setGraphState] = useState<GraphState>({ hasEntries: false, entryCount: 0 })
  const [submitting, setSubmitting] = useState(false)
  const [signedIn, setSignedIn] = useState<boolean | null>(null)
  const [error, setError] = useState("")
  const [success, setSuccess] = useState("")

  // Entry form
  const [canonicalName, setCanonicalName] = useState("")
  const [scopeJustification, setScopeJustification] = useState("")

  // Definition form
  const [entryId, setEntryId] = useState(initialEntryId)
  const [defBody, setDefBody] = useState("")

  // Edge form
  const [fromEntryId, setFromEntryId] = useState("")
  const [toEntryId, setToEntryId] = useState("")
  const [edgeType, setEdgeType] = useState("CONTAINS")
  const [edgeNote, setEdgeNote] = useState("")

  // Challenge form
  const [targetType, setTargetType] = useState(initialTargetType)
  const [targetId, setTargetId] = useState(initialTargetId)
  const [challengeType, setChallengeType] = useState("EQUIVOCATION")
  const [reasoning, setReasoning] = useState("")
  const [contestCoins, setContestCoins] = useState("")

  useEffect(() => {
    let current = true
    fetch("/api/entries?limit=1")
      .then(res => res.json())
      .then(data => { if (current) setGraphState({ hasEntries: data.count > 0, entryCount: data.count }) })
      .catch(() => {})
    fetch("/api/auth/session", { cache: "no-store" })
      .then(response => { if (current) setSignedIn(response.ok) })
      .catch(() => { if (current) setSignedIn(false) })
    return () => { current = false }
  }, [])

  const pipeline: { id: Act; label: string; desc: string; blocked?: string }[] = [
    { id: "ENTRY", label: "Entry", desc: "Name a human-made construct and assert why it's in scope." },
    {
      id: "DEFINITION", label: "Definition", desc: "File the first carving for an entry that does not yet have one.",
      blocked: !graphState.hasEntries ? "No entries exist yet — propose an entry first." : undefined,
    },
    {
      id: "EDGE", label: "Edge", desc: "Define a typed relationship between two existing entries.",
      blocked: !graphState.hasEntries ? "No entries exist yet — propose an entry first." : undefined,
    },
    {
      id: "CHALLENGE", label: "Contest", desc: "Contest a confirmed entry, definition, edge, or separately filed label. The target's state chooses the screen.",
      blocked: !graphState.hasEntries ? "No entries to challenge yet." : undefined,
    },
  ]

  const submit = async () => {
    setError("")
    if (signedIn !== true) {
      setError(signedIn === null ? "Checking your session. Please try again." : "You must be signed in to contribute.")
      return
    }
    setSubmitting(true)
    // No X-User-Id — auth is via the httpOnly JWT cookie sent automatically by the browser
    // one command per submission: the v2 door refuses a command without a caller idempotency key
    const headers: Record<string, string> = { "Content-Type": "application/json", "Idempotency-Key": newCommandKey(`contribute.${act}`) }

    try {
      let res: Response
      if (act === "ENTRY") {
        if (!canonicalName.trim() || !scopeJustification.trim()) { setError("All fields required"); setSubmitting(false); return }
        res = await fetch("/api/entries", { method: "POST", headers, body: JSON.stringify({ canonicalName, scopeJustification }) })
      } else if (act === "DEFINITION") {
        if (!entryId.trim() || !defBody.trim()) { setError("All fields required"); setSubmitting(false); return }
        res = await fetch("/api/definitions", { method: "POST", headers, body: JSON.stringify({ entryId, body: defBody }) })
      } else if (act === "EDGE") {
        if (!fromEntryId.trim() || !toEntryId.trim()) { setError("Both entry IDs required"); setSubmitting(false); return }
        res = await fetch("/api/edges", { method: "POST", headers, body: JSON.stringify({ fromEntryId, toEntryId, edgeType, note: edgeNote }) })
      } else if (act === "CHALLENGE") {
        if (!targetId.trim() || !reasoning.trim()) { setError("Target ID and reasoning required"); setSubmitting(false); return }
        const coins = Number(contestCoins)
        res = await fetch("/api/contest", {
          method: "POST", headers,
          body: JSON.stringify({ targetType, targetId, defect: challengeType, reasoning, mode: "STRIKE", ...(Number.isFinite(coins) && coins > 0 ? { coins } : {}) }),
        })
      } else {
        setSubmitting(false); return
      }

      if (res!.ok) {
        setSuccess("Submitted. Awaiting verification.")
        setTimeout(() => router.push("/entries"), 1500)
      } else {
        const data = await res!.json()
        setError(data.error || "Submission failed.")
      }
    } catch { setError("Submission failed.") }
    finally { setSubmitting(false) }
  }

  if (success) {
    return (
      <div style={{ maxWidth: "640px", margin: "0 auto", padding: "4rem 2rem", textAlign: "center" }}>
        <p style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontSize: "1.1rem", color: "var(--status-accepted)", fontStyle: "italic" }}>
          {success}
        </p>
      </div>
    )
  }

  return (
    <div style={{ maxWidth: "640px", margin: "0 auto", padding: "4rem 2rem" }}>
      <div style={{ marginBottom: "3rem" }}>
        <p style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.7rem", letterSpacing: "0.2em", textTransform: "uppercase", color: "var(--text-muted)", marginBottom: "0.5rem" }}>
          Contribute
        </p>
        <h1 style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontSize: "1.75rem", fontWeight: "normal", color: "var(--text)" }}>
          {act ? `${act.charAt(0) + act.slice(1).toLowerCase()} proposal` : "Select an act"}
        </h1>
      </div>

      {!act ? (
        <div style={{ display: "flex", flexDirection: "column" }}>
          {pipeline.map((p, i) => (
            <button
              key={p.id}
              onClick={() => !p.blocked && setAct(p.id)}
              disabled={!!p.blocked}
              style={{
                background: "none", border: "none", borderBottom: "1px solid var(--border-dim)",
                padding: "1.25rem 0", textAlign: "left", cursor: p.blocked ? "not-allowed" : "pointer",
                color: "inherit", opacity: p.blocked ? 0.4 : 1,
              }}
            >
              <div style={{ display: "flex", gap: "0.75rem", alignItems: "baseline", marginBottom: "0.35rem" }}>
                <span style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.6rem", color: "var(--text-muted)" }}>{i + 1}</span>
                <span style={{ fontFamily: "'Courier New', Courier, monospace", fontSize: "0.7rem", letterSpacing: "0.15em", textTransform: "uppercase", color: p.blocked ? "var(--text-muted)" : "var(--accent-dim)" }}>
                  {p.label}
                </span>
              </div>
              <p style={{ fontSize: "0.875rem", color: "var(--text-muted)", lineHeight: "1.6", paddingLeft: "1.5rem" }}>
                {p.blocked ? p.blocked : p.desc}
              </p>
            </button>
          ))}
        </div>
      ) : (
        <div>
          <button
            onClick={() => { setAct(null); setError("") }}
            style={{ background: "none", border: "none", cursor: "pointer", fontSize: "0.8rem", letterSpacing: "0.1em", textTransform: "uppercase", color: "var(--text-muted)", padding: 0, marginBottom: "2rem" }}
          >
            ← Back
          </button>

          {error && <div className="error-box" style={{ marginBottom: "1.5rem" }}>{error}</div>}

          <form onSubmit={e => { e.preventDefault(); submit() }} style={{ display: "flex", flexDirection: "column" }}>
            {act === "ENTRY" && (
              <>
                <FieldGroup label="Canonical Name" required><TI value={canonicalName} onChange={setCanonicalName} placeholder="e.g., patent-system" /></FieldGroup>
                <FieldGroup label="Scope Justification" required>
                  <TA value={scopeJustification} onChange={setScopeJustification} placeholder="Assert in one sentence why this construct is human-made and structured to persist." rows={3} />
                </FieldGroup>
              </>
            )}
            {act === "DEFINITION" && (
              <>
                <FieldGroup label="Entry ID" required><TI value={entryId} onChange={setEntryId} placeholder="Entry ID from the catalogue" /></FieldGroup>
                <FieldGroup label="Definition Body" required>
                  <TA value={defBody} onChange={setDefBody} placeholder="Specify its parameters and persistence mechanisms in full. To correct an accepted definition, use a REPLACE contest instead." rows={6} />
                </FieldGroup>
              </>
            )}
            {act === "EDGE" && (
              <>
                <FieldGroup label="From Entry ID" required><TI value={fromEntryId} onChange={setFromEntryId} placeholder="Source entry" /></FieldGroup>
                <FieldGroup label="To Entry ID" required><TI value={toEntryId} onChange={setToEntryId} placeholder="Target entry" /></FieldGroup>
                <FieldGroup label="Edge Type" required>
                  <select value={edgeType} onChange={e => setEdgeType(e.target.value)} style={{ width: "100%" }}>
                    {["CONTAINS", "INSTANCE_OF", "DERIVED_FROM", "DEPENDS_ON", "EXPLICIT_FORM_OF", "SUPERSEDES"].map(t => (
                      <option key={t} value={t}>{t.replace(/_/g, " ")}</option>
                    ))}
                  </select>
                </FieldGroup>
                <FieldGroup label="Note"><TI value={edgeNote} onChange={setEdgeNote} placeholder="Optional explanation of this relationship" /></FieldGroup>
              </>
            )}
            {act === "CHALLENGE" && (
              <>
                <FieldGroup label="Target Type" required>
                  <select value={targetType} onChange={e => setTargetType(e.target.value)} style={{ width: "100%" }}>
                    {["ENTRY", "DEFINITION", "EDGE", "LABEL"].map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </FieldGroup>
                <FieldGroup label="Target ID" required><TI value={targetId} onChange={setTargetId} placeholder="ID of the thing you're challenging" /></FieldGroup>
                <FieldGroup label="Challenge Type" required>
                  <select value={challengeType} onChange={e => setChallengeType(e.target.value)} style={{ width: "100%" }}>
                    {[
                      ["EQUIVOCATION", "Equivocation — name/definition conflates two constructs"],
                      ["MISCLASSIFICATION", "Misclassification — classified incorrectly"],
                      ["DEFINITION_FAILS_TO_CARVE", "Definition fails to carve — doesn't mark a real distinction"],
                      ["PARAMETER_GAP", "Parameter gap — missing parameters or persistence mechanisms"],
                      ["SUPERSEDED_BY", "Superseded by — a better entry/definition exists"],
                      ["OUT_OF_SCOPE", "Out of scope — not human-made"],
                    ].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </FieldGroup>
                <FieldGroup label="Reasoning" required>
                  <TA value={reasoning} onChange={setReasoning} placeholder="Explain your challenge." rows={5} />
                </FieldGroup>
                <FieldGroup label="Coins (if the target is attested)">
                  <TI value={contestCoins} onChange={setContestCoins} placeholder="Attested targets require a raid stake of at least 1 coin" />
                </FieldGroup>
              </>
            )}

            <div style={{ display: "flex", gap: "1rem", alignItems: "center", marginTop: "0.5rem" }}>
              <button type="submit" className="btn-primary" disabled={submitting || signedIn !== true}>
                {submitting ? "Submitting…" : signedIn === null ? "Checking session…" : "Submit"}
              </button>
              {signedIn === false && (
                <span style={{ fontSize: "0.8rem", color: "var(--status-rejected)" }}>Sign in to contribute</span>
              )}
            </div>
          </form>
        </div>
      )}
    </div>
  )
}

export default function ContributePage() {
  return (
    <Suspense>
      <ContributeInner />
    </Suspense>
  )
}
