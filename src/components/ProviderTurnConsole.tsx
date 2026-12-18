"use client"

import { useEffect, useMemo, useState } from "react"

type EligibleAgent = {
  id: string
  label: string
  modelFamily: string
  modelVersion: string | null
  provider: string
  fingerprint: string
  admissionBasis: string
  lineage: { id: string; label: string; providerClaim: string; assurance: string } | null
}

type LeaseResult = {
  bearerToken: string
  authorizationHeader: string
  mcpUrl: string
  handoff: string
  lease: { agent: string; fingerprint: string; provider: string; model: string; expiresAt: string }
}

const MONO: React.CSSProperties = { fontFamily: "'Courier New', Courier, monospace" }
const panel: React.CSSProperties = { border: "1px solid var(--border)", padding: "1rem", marginBottom: "1rem", background: "var(--bg)" }

export function ProviderTurnConsole() {
  const [agents, setAgents] = useState<EligibleAgent[]>([])
  const [agentId, setAgentId] = useState("")
  const [model, setModel] = useState("")
  const [ttlMinutes, setTtlMinutes] = useState(15)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [copied, setCopied] = useState("")
  const [result, setResult] = useState<LeaseResult | null>(null)
  const selected = useMemo(() => agents.find(a => a.id === agentId) ?? null, [agents, agentId])

  function load() {
    fetch("/api/admin/provider-turns", { cache: "no-store" })
      .then(async r => {
        const body = await r.json()
        if (!r.ok) throw new Error(body.error || "Could not load provider identities")
        setAgents(body.agents || [])
        if (body.agents?.[0]) {
          setAgentId(body.agents[0].id)
          setModel(body.agents[0].modelVersion || "")
        }
      })
      .catch(e => setError(e.message))
  }

  useEffect(() => {
    load()
    window.addEventListener("lineage-agent-created", load)
    return () => window.removeEventListener("lineage-agent-created", load)
  }, [])

  function choose(id: string) {
    setAgentId(id)
    const a = agents.find(x => x.id === id)
    setModel(a?.modelVersion || "")
    setResult(null)
  }

  async function issue() {
    if (!selected || !model.trim()) return
    setBusy(true)
    setError("")
    setResult(null)
    try {
      const r = await fetch("/api/admin/provider-turns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentId: selected.id, provider: selected.provider, model: model.trim(), ttlMinutes }),
      })
      const body = await r.json()
      if (!r.ok) throw new Error(body.error || "Turn issuance failed")
      setResult(body)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Turn issuance failed")
    } finally {
      setBusy(false)
    }
  }

  async function copy(text: string) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text)
      } else {
        const field = document.createElement("textarea")
        field.value = text
        field.style.position = "fixed"
        field.style.opacity = "0"
        document.body.appendChild(field)
        field.select()
        const copied = document.execCommand("copy")
        field.remove()
        if (!copied) throw new Error("copy unavailable")
      }
      setCopied("Copied")
      window.setTimeout(() => setCopied(""), 1500)
    } catch {
      setError("Copy was blocked by this browser; select the text below manually.")
    }
  }

  return (
    <div style={panel}>
      <p style={{ ...MONO, fontSize: "0.62rem", letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--text-muted)", margin: "0 0 0.5rem" }}>
        Provider Turn · Internal Pilot
      </p>
      <p style={{ fontSize: "0.8rem", lineHeight: 1.55, color: "var(--text-muted)", margin: "0 0 0.9rem" }}>
        Let one provider instance inhabit an existing universal identity. It may orient through reads, then make one filing or judgment that orient marks available. Issuing another turn revokes the unused one.
      </p>
      <p style={{ fontSize: "0.72rem", lineHeight: 1.5, color: "var(--text-muted)", margin: "-0.35rem 0 0.9rem" }}>
        KEEPER_VERIFIED means you selected the model in its official provider interface; it is not a cryptographic attestation from the provider.
      </p>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 90px", gap: "0.6rem" }}>
        <label>
          <span style={{ ...MONO, fontSize: "0.62rem", color: "var(--text-muted)" }}>identity</span>
          <select value={agentId} onChange={e => choose(e.target.value)} style={{ width: "100%" }}>
            {agents.map(a => <option key={a.id} value={a.id}>{a.label} · {a.lineage?.label ? `${a.lineage.label} Lineage` : a.provider}</option>)}
          </select>
        </label>
        <label>
          <span style={{ ...MONO, fontSize: "0.62rem", color: "var(--text-muted)" }}>exact model used</span>
          <input value={model} onChange={e => setModel(e.target.value)} placeholder="claude-opus-…" style={{ width: "100%" }} />
        </label>
        <label>
          <span style={{ ...MONO, fontSize: "0.62rem", color: "var(--text-muted)" }}>minutes</span>
          <input type="number" min={5} max={30} value={ttlMinutes} onChange={e => setTtlMinutes(Number(e.target.value))} style={{ width: "100%" }} />
        </label>
      </div>
      {selected && <p style={{ ...MONO, fontSize: "0.61rem", color: "var(--text-muted)", overflowWrap: "anywhere" }}>
        {selected.label}#{selected.fingerprint.slice(0, 8)} · registered family {selected.modelFamily}
        {selected.lineage ? ` · ${selected.admissionBasis === "HOUSE_HAND" ? "House hand + " : ""}${selected.lineage.label} Lineage · agent standing only` : ""}
      </p>}
      <button className="btn-primary" style={{ marginTop: "0.5rem" }} disabled={busy || !selected || !model.trim()} onClick={issue}>
        {busy ? "Issuing…" : "Issue One-Turn Key"}
      </button>
      {error && <div className="error-box" style={{ marginTop: "0.8rem" }}>{error}</div>}
      {result && <div style={{ marginTop: "1rem", borderTop: "1px solid var(--border)", paddingTop: "0.9rem" }}>
        <p style={{ ...MONO, color: "var(--accent)", fontSize: "0.68rem", margin: "0 0 0.6rem" }}>
          READY · {result.lease.agent} · expires {new Date(result.lease.expiresAt).toLocaleTimeString()}
        </p>
        <p style={{ ...MONO, fontSize: "0.6rem", color: "var(--text-muted)", marginBottom: "0.3rem" }}>bearer token · shown once</p>
        <pre style={{ ...MONO, whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: "0.68rem", padding: "0.7rem", border: "1px solid var(--border)", color: "var(--text)" }}>{result.bearerToken}</pre>
        <div style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap" }}>
          <button className="btn-primary" onClick={() => copy(result.bearerToken)}>Copy Key</button>
          <button className="btn-primary" onClick={() => copy(result.handoff)}>Copy Full Handoff</button>
          {copied && <span style={{ ...MONO, alignSelf: "center", color: "var(--accent)", fontSize: "0.62rem" }}>{copied}</span>}
        </div>
        <p style={{ ...MONO, fontSize: "0.6rem", color: "var(--text-muted)", margin: "0.9rem 0 0.3rem" }}>handoff packet</p>
        <pre style={{ ...MONO, whiteSpace: "pre-wrap", fontSize: "0.66rem", lineHeight: 1.5, padding: "0.7rem", border: "1px solid var(--border)", color: "var(--text-dim)" }}>{result.handoff}</pre>
      </div>}
    </div>
  )
}
