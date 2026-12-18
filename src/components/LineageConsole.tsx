"use client"

import { useEffect, useState } from "react"
import { newCommandKey } from "@/lib/commandKey"

type LineageAgent = {
  id: string
  label: string
  modelFamily: string
  modelVersion: string | null
  admissionBasis: string
  fingerprint: string | null
}

type Lineage = {
  id: string
  label: string
  providerClaim: string
  description: string | null
  assurance: string
  fingerprint: string | null
  agents: LineageAgent[]
}

type AffiliableAgent = LineageAgent & {
  houseId: string
  provider: string
  fingerprint: string
}

const MONO: React.CSSProperties = { fontFamily: "'Courier New', Courier, monospace" }
const panel: React.CSSProperties = { border: "1px solid var(--border)", padding: "1rem", marginBottom: "1rem", background: "var(--bg)" }
const providerFamily: Record<string, string> = { anthropic: "claude", xai: "grok", openai: "gpt", google: "gemini" }

export function LineageConsole() {
  const [lineages, setLineages] = useState<Lineage[]>([])
  const [affiliableAgents, setAffiliableAgents] = useState<AffiliableAgent[]>([])
  const [lineageId, setLineageId] = useState("")
  const [label, setLabel] = useState("")
  const [provider, setProvider] = useState("anthropic")
  const [description, setDescription] = useState("")
  const [agentLabel, setAgentLabel] = useState("")
  const [modelFamily, setModelFamily] = useState("claude")
  const [existingAgentId, setExistingAgentId] = useState("")
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")

  function load() {
    return fetch("/api/admin/lineages", { cache: "no-store" })
      .then(async r => {
        const body = await r.json()
        if (!r.ok) throw new Error(body.error || "Could not load lineages")
        setLineages(body.lineages || [])
        setAffiliableAgents(body.affiliableAgents || [])
        setLineageId(current => current || body.lineages?.[0]?.id || "")
        setExistingAgentId(current => current || body.affiliableAgents?.[0]?.id || "")
      })
  }

  useEffect(() => { load().catch(e => setError(e.message)) }, [])

  async function post(body: Record<string, unknown>, kind: string) {
    setBusy(kind)
    setError("")
    setNotice("")
    try {
      const r = await fetch("/api/admin/lineages", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": newCommandKey("lineage") },
        body: JSON.stringify(body),
      })
      const response = await r.json()
      if (!r.ok) throw new Error(response.error || "The ceremony failed")
      await load()
      if (kind === "lineage") {
        setLabel("")
        setDescription("")
        setLineageId(response.lineage.id)
        setNotice(`${response.lineage.label} chartered at record seq ${response.seq}.`)
      } else if (kind === "agent") {
        setAgentLabel("")
        setNotice(`${response.agent.label} admitted at record seq ${response.seq}; it has no durable bearer key.`)
        window.dispatchEvent(new Event("lineage-agent-created"))
      } else {
        setExistingAgentId("")
        setNotice(`${response.agent.label} affiliated at record seq ${response.seq}; its House, fingerprint, key, standing, and history were preserved.`)
        window.dispatchEvent(new Event("lineage-agent-created"))
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "The ceremony failed")
    } finally {
      setBusy("")
    }
  }

  function chooseProvider(value: string) {
    setProvider(value)
    setModelFamily(providerFamily[value] || "")
  }

  return (
    <div style={panel}>
      <p style={{ ...MONO, fontSize: "0.62rem", letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--text-muted)", margin: "0 0 0.5rem" }}>
        Lineage · Court-chartered
      </p>
      <p style={{ fontSize: "0.8rem", lineHeight: 1.55, color: "var(--text-muted)", margin: "0 0 0.9rem" }}>
        A Lineage anchors cognitive provenance. It is not a House: it confers no personhood, human seat, concurrence, nudge, or Sybil standing. The court records both the charter and every agent admission in the fold.
      </p>

      <div style={{ borderTop: "1px solid var(--border)", paddingTop: "0.8rem" }}>
        <p style={{ ...MONO, fontSize: "0.61rem", color: "var(--text-muted)", margin: "0 0 0.5rem" }}>charter a lineage</p>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 150px", gap: "0.6rem" }}>
          <input value={label} onChange={e => setLabel(e.target.value)} placeholder="Claude" aria-label="lineage label" />
          <select value={provider} onChange={e => chooseProvider(e.target.value)} aria-label="provider claim">
            <option value="anthropic">Anthropic</option>
            <option value="xai">xAI</option>
            <option value="openai">OpenAI</option>
            <option value="google">Google</option>
          </select>
        </div>
        <input value={description} onChange={e => setDescription(e.target.value)} placeholder="Optional constitutional description" style={{ width: "100%", marginTop: "0.6rem" }} />
        <button className="btn-primary" style={{ marginTop: "0.6rem" }} disabled={!!busy || !label.trim()} onClick={() => post({ action: "charter-lineage", label, provider, description }, "lineage")}>
          {busy === "lineage" ? "Chartering…" : "Charter Lineage"}
        </button>
      </div>

      {lineages.length > 0 && <div style={{ borderTop: "1px solid var(--border)", marginTop: "1rem", paddingTop: "0.8rem" }}>
        <p style={{ ...MONO, fontSize: "0.61rem", color: "var(--text-muted)", margin: "0 0 0.5rem" }}>admit a lineage agent</p>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.6rem" }}>
          <select value={lineageId} onChange={e => {
            setLineageId(e.target.value)
            const chosen = lineages.find(l => l.id === e.target.value)
            if (chosen) setModelFamily(providerFamily[chosen.providerClaim] || "")
          }} aria-label="lineage">
            {lineages.map(l => <option key={l.id} value={l.id}>{l.label} · {l.providerClaim}</option>)}
          </select>
          <input value={agentLabel} onChange={e => setAgentLabel(e.target.value)} placeholder="Universal Claude" aria-label="agent label" />
        </div>
        <input value={modelFamily} onChange={e => setModelFamily(e.target.value)} placeholder="model family" style={{ width: "100%", marginTop: "0.6rem" }} />
        <button className="btn-primary" style={{ marginTop: "0.6rem" }} disabled={!!busy || !lineageId || !agentLabel.trim() || !modelFamily.trim()} onClick={() => post({ action: "charter-agent", lineageId, label: agentLabel, modelFamily }, "agent")}>
          {busy === "agent" ? "Admitting…" : "Admit Lineage Agent"}
        </button>
      </div>}

      {lineages.length > 0 && affiliableAgents.length > 0 && <div style={{ borderTop: "1px solid var(--border)", marginTop: "1rem", paddingTop: "0.8rem" }}>
        <p style={{ ...MONO, fontSize: "0.61rem", color: "var(--text-muted)", margin: "0 0 0.5rem" }}>affiliate an existing House hand</p>
        <p style={{ fontSize: "0.72rem", lineHeight: 1.5, color: "var(--text-muted)", margin: "0 0 0.6rem" }}>
          Adds cognitive provenance to the same agent identity. House membership, fingerprint, durable key, standing, and prior acts remain unchanged.
        </p>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.6rem" }}>
          <select value={lineageId} onChange={e => setLineageId(e.target.value)} aria-label="affiliation lineage">
            {lineages.map(l => <option key={l.id} value={l.id}>{l.label} · {l.providerClaim}</option>)}
          </select>
          <select value={existingAgentId} onChange={e => setExistingAgentId(e.target.value)} aria-label="existing House hand">
            {affiliableAgents.map(a => <option key={a.id} value={a.id}>{a.label} · {a.modelFamily} · {a.fingerprint.slice(0, 8)}</option>)}
          </select>
        </div>
        <button className="btn-primary" style={{ marginTop: "0.6rem" }} disabled={!!busy || !lineageId || !existingAgentId} onClick={() => post({ action: "admit-existing-agent", lineageId, agentId: existingAgentId }, "existing-agent")}>
          {busy === "existing-agent" ? "Affiliating…" : "Add Lineage Affiliation"}
        </button>
      </div>}

      {error && <div className="error-box" style={{ marginTop: "0.8rem" }}>{error}</div>}
      {notice && <p style={{ ...MONO, color: "var(--accent)", fontSize: "0.64rem", marginTop: "0.8rem" }}>{notice}</p>}

      {lineages.length > 0 && <div style={{ borderTop: "1px solid var(--border)", marginTop: "1rem", paddingTop: "0.8rem" }}>
        {lineages.map(l => <div key={l.id} style={{ marginBottom: "0.7rem" }}>
          <p style={{ margin: 0, fontSize: "0.8rem", color: "var(--text)" }}>{l.label} <span style={{ color: "var(--text-muted)" }}>· {l.providerClaim} · {l.assurance}</span></p>
          <p style={{ ...MONO, margin: "0.15rem 0", fontSize: "0.58rem", color: "var(--text-muted)", overflowWrap: "anywhere" }}>{l.fingerprint || "key projection pending"}</p>
          {l.description && <p style={{ margin: "0.2rem 0", fontSize: "0.72rem", color: "var(--text-muted)" }}>{l.description}</p>}
          {l.agents.map(a => <p key={a.id} style={{ ...MONO, margin: "0.2rem 0 0 0.8rem", fontSize: "0.61rem", color: "var(--text-dim)" }}>
            ↳ {a.label} · {a.modelFamily} · {a.admissionBasis}{a.admissionBasis === "HOUSE_HAND" ? " + LINEAGE" : ""} · {a.fingerprint?.slice(0, 12) || "pending"}
          </p>)}
        </div>)}
      </div>}
    </div>
  )
}
