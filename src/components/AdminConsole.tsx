"use client"

import { useEffect, useState } from "react"
import { newCommandKey } from "@/lib/commandKey"
import type { ForgeV3Realm } from "@/lib/forgeV3Realm"

type PromoteStatus = "ACCEPTED" | "REJECTED" | "PENDING" | "PROVISIONAL"
type TargetType = "ENTRY" | "DEFINITION" | "EDGE"

type ChallengeResolution = "ACCEPTED" | "REJECTED"
type RaidVerdict = "STRUCK" | "UPHELD"

const MONO: React.CSSProperties = { fontFamily: "'Courier New', Courier, monospace" }
const panelStyle: React.CSSProperties = {
  border: "1px solid var(--border)",
  padding: "1rem",
  marginBottom: "1rem",
  background: "var(--bg)",
}

const TX_HASH = /^0x[0-9a-f]{64}$/

export function parseForgeReceiptHashes(text: string) {
  const values = text.split(/[\s,]+/).map(value => value.trim()).filter(Boolean)
  const normalized = values.map(value => value.startsWith("0X") ? `0x${value.slice(2).toLowerCase()}` : value.toLowerCase())
  const invalid = normalized.filter(value => !TX_HASH.test(value))
  return { hashes: [...new Set(normalized.filter(value => TX_HASH.test(value)))], invalid }
}

const FORGE_DIAL_KEYS = [
  "FORGE_OPEN", "FORGE_PROOF_V3", "FORGE_RECEIPTS_OPEN", "FORGE_CHAIN_ID",
  "FORGE_INGOT_CONTRACT", "FORGE_MOLT_CONTRACT",
] as const

export function AdminConsole({ forgeRealm }: { forgeRealm: ForgeV3Realm }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [result, setResult] = useState<string>("")
  const [forgeResult, setForgeResult] = useState<string>("")

  const [promote, setPromote] = useState({ targetType: "ENTRY" as TargetType, targetId: "", status: "ACCEPTED" as PromoteStatus, note: "" })
  const [challenge, setChallenge] = useState({ challengeId: "", status: "ACCEPTED" as ChallengeResolution, resolution: "" })
  const [raid, setRaid] = useState({ raidId: "", verdict: "UPHELD" as RaidVerdict })
  const [forgeReceipts, setForgeReceipts] = useState("")
  const [forgeDials, setForgeDials] = useState<Record<string, unknown> | null>(null)
  const [forgeDialResult, setForgeDialResult] = useState("")

  async function refreshForgeDials() {
    const response = await fetch("/api/admin/shadow-dial", { cache: "no-store" })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(typeof payload.error === "string" ? payload.error : "Forge dial read failed")
    setForgeDials(payload.dials ?? {})
    return payload
  }

  useEffect(() => {
    let current = true
    fetch("/api/admin/shadow-dial", { cache: "no-store" })
      .then(async response => {
        const payload = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(typeof payload.error === "string" ? payload.error : "Forge dial read failed")
        if (current) setForgeDials(payload.dials ?? {})
      })
      .catch(error => {
        if (current) setForgeDialResult(error instanceof Error ? error.message : "Forge dial read failed")
      })
    return () => { current = false }
  }, [])

  async function postJson(path: string, body: unknown, label: string) {
    setBusy(label)
    setResult("")
    try {
      const r = await fetch(path, {
        method: "POST",
        // one key per click: the court's doors are command doors, and v2 refuses a keyless command
        headers: { "Content-Type": "application/json", "Idempotency-Key": newCommandKey(`admin.${label}`) },
        body: JSON.stringify(body),
      })
      const j = await r.json().catch(() => ({}))
      setResult(JSON.stringify({ status: r.status, path, response: j }, null, 2))
    } catch (e) {
      setResult(JSON.stringify({ path, error: e instanceof Error ? e.message : "request failed" }, null, 2))
    } finally {
      setBusy(null)
    }
  }

  async function admitForgeReceipts() {
    const { hashes, invalid } = parseForgeReceiptHashes(forgeReceipts)
    if (invalid.length || !hashes.length) {
      const message = JSON.stringify({
        operation: "admit forge receipts",
        error: invalid.length ? "Every item must be a 0x-prefixed 32-byte transaction hash." : "Paste at least one transaction hash.",
        invalid,
      }, null, 2)
      setForgeResult(message)
      setResult(message)
      return
    }
    setBusy("forge-receipts")
    setForgeResult(`Checking receipt 1 of ${hashes.length}…`)
    setResult("")
    const results: Array<{ txHash: string; status: number | null; ok: boolean; response?: unknown; error?: string }> = []
    for (const [index, txHash] of hashes.entries()) {
      setForgeResult(`Checking receipt ${index + 1} of ${hashes.length}…`)
      try {
        const response = await fetch("/api/admin/ingot-receipt", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ txHash }),
        })
        const payload = await response.json().catch(() => ({}))
        results.push({ txHash, status: response.status, ok: response.ok, response: payload })
      } catch (error) {
        results.push({ txHash, status: null, ok: false, error: error instanceof Error ? error.message : "request failed" })
      }
    }
    const message = JSON.stringify({
      operation: "admit forge receipts",
      submitted: hashes.length,
      admitted: results.filter(item => item.ok).length,
      failed: results.filter(item => !item.ok).length,
      results,
    }, null, 2)
    setForgeResult(message)
    setResult(message)
    setBusy(null)
  }

  return (
    <div>
      <div style={panelStyle}>
        <p style={{ ...MONO, fontSize: "0.62rem", letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--text-muted)", margin: "0 0 0.8rem" }}>
          Forge V3 Recorded Status · {forgeRealm.environment}
        </p>
        <p style={{ fontSize: "0.78rem", color: "var(--text-muted)", lineHeight: 1.55, margin: "0 0 0.7rem" }}>
          This panel is deliberately read-only. Forge configuration and opening are canonical
          governance changes; each requires an offline, evidence-bound ceremony and explicit
          keeper approval. The application can inspect those facts but cannot create them here.
        </p>
        <div style={{ ...MONO, fontSize: "0.66rem", color: "var(--text-dim)", overflowWrap: "anywhere", lineHeight: 1.55 }}>
          <div>chain {forgeRealm.chainId}</div>
          <div>checkpoint {forgeRealm.checkpoint}</div>
          <div>ingot {forgeRealm.ingot}</div>
          <div>MOLT {forgeRealm.molt}</div>
        </div>
        <div style={{ display: "grid", gap: "0.45rem", marginTop: "0.8rem" }}>
          {FORGE_DIAL_KEYS.map(key => (
            <div key={key} style={{ ...MONO, display: "flex", justifyContent: "space-between", gap: "1rem", fontSize: "0.64rem" }}>
              <span>{key}</span><span>{forgeDials ? JSON.stringify(forgeDials[key] ?? null) : "loading…"}</span>
            </div>
          ))}
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.55rem", marginTop: "0.9rem" }}>
          <button disabled={!!busy} onClick={() => refreshForgeDials().catch(error => setForgeDialResult(error instanceof Error ? error.message : "Forge dial read failed"))}>
            Refresh
          </button>
        </div>
        {forgeDialResult ? <pre style={{ ...MONO, fontSize: "0.66rem", whiteSpace: "pre-wrap", overflowWrap: "anywhere", lineHeight: 1.5, margin: "0.8rem 0 0" }}>{forgeDialResult}</pre> : null}
      </div>

      <div style={panelStyle}>
        <p style={{ ...MONO, fontSize: "0.62rem", letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--text-muted)", margin: "0 0 0.8rem" }}>
          Admit Finalized Forge Receipts
        </p>
        <p style={{ fontSize: "0.78rem", color: "var(--text-muted)", lineHeight: 1.55, margin: "0 0 0.7rem" }}>
          Paste one transaction hash per line. Each receipt is independently fetched from the recorded chain, required to be finalized, and decoded against the recorded Forge contracts before it can enter Systema.
        </p>
        <label style={{ display: "block" }}>
          <span style={{ ...MONO, fontSize: "0.62rem", color: "var(--text-muted)" }}>transaction hashes</span>
          <textarea
            value={forgeReceipts}
            onChange={event => setForgeReceipts(event.target.value)}
            placeholder={"0x…\n0x…"}
            rows={7}
            spellCheck={false}
            style={{ width: "100%", resize: "vertical", fontFamily: "'Courier New', Courier, monospace", fontSize: "0.72rem" }}
          />
        </label>
        <button className="btn-primary" style={{ marginTop: "0.7rem" }} disabled={!!busy || !forgeReceipts.trim()} onClick={admitForgeReceipts}>
          {busy === "forge-receipts" ? "Checking and admitting…" : "Admit Forge Receipts"}
        </button>
        {forgeResult ? (
          <div aria-live="polite" style={{ border: "1px solid var(--border)", padding: "0.75rem", marginTop: "0.8rem", background: "var(--bg-soft, var(--bg))" }}>
            <p style={{ ...MONO, fontSize: "0.62rem", letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--text-muted)", margin: "0 0 0.45rem" }}>
              Forge Receipt Result
            </p>
            <pre style={{ ...MONO, fontSize: "0.68rem", whiteSpace: "pre-wrap", overflowWrap: "anywhere", lineHeight: 1.5, color: "var(--text-dim)", margin: 0 }}>
              {forgeResult}
            </pre>
          </div>
        ) : null}
      </div>

      <div style={panelStyle}>
        <p style={{ ...MONO, fontSize: "0.62rem", letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--text-muted)", margin: "0 0 0.8rem" }}>
          Promote Or Revert Act Status
        </p>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.6rem" }}>
          <label>
            <span style={{ ...MONO, fontSize: "0.62rem", color: "var(--text-muted)" }}>target type</span>
            <select value={promote.targetType} onChange={e => setPromote(p => ({ ...p, targetType: e.target.value as TargetType }))}>
              <option>ENTRY</option><option>DEFINITION</option><option>EDGE</option>
            </select>
          </label>
          <label>
            <span style={{ ...MONO, fontSize: "0.62rem", color: "var(--text-muted)" }}>status</span>
            <select value={promote.status} onChange={e => setPromote(p => ({ ...p, status: e.target.value as PromoteStatus }))}>
              <option>ACCEPTED</option><option>REJECTED</option><option>PENDING</option><option>PROVISIONAL</option>
            </select>
          </label>
        </div>
        <label style={{ display: "block", marginTop: "0.6rem" }}>
          <span style={{ ...MONO, fontSize: "0.62rem", color: "var(--text-muted)" }}>target id</span>
          <input value={promote.targetId} onChange={e => setPromote(p => ({ ...p, targetId: e.target.value }))} placeholder="cuid" />
        </label>
        <label style={{ display: "block", marginTop: "0.6rem" }}>
          <span style={{ ...MONO, fontSize: "0.62rem", color: "var(--text-muted)" }}>note (optional)</span>
          <input value={promote.note} onChange={e => setPromote(p => ({ ...p, note: e.target.value }))} placeholder="admin note" />
        </label>
        <button className="btn-primary" style={{ marginTop: "0.7rem" }} disabled={!!busy || !promote.targetId.trim()} onClick={() => postJson("/api/admin/promote", { ...promote, targetId: promote.targetId.trim(), note: promote.note.trim() || undefined }, "promote")}>
          {busy === "promote" ? "Running..." : "Run Promote"}
        </button>
      </div>

      <div style={panelStyle}>
        <p style={{ ...MONO, fontSize: "0.62rem", letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--text-muted)", margin: "0 0 0.8rem" }}>
          Resolve Challenge
        </p>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.6rem" }}>
          <label>
            <span style={{ ...MONO, fontSize: "0.62rem", color: "var(--text-muted)" }}>challenge id</span>
            <input value={challenge.challengeId} onChange={e => setChallenge(c => ({ ...c, challengeId: e.target.value }))} placeholder="cuid" />
          </label>
          <label>
            <span style={{ ...MONO, fontSize: "0.62rem", color: "var(--text-muted)" }}>status</span>
            <select value={challenge.status} onChange={e => setChallenge(c => ({ ...c, status: e.target.value as ChallengeResolution }))}>
              <option>ACCEPTED</option><option>REJECTED</option>
            </select>
          </label>
        </div>
        <label style={{ display: "block", marginTop: "0.6rem" }}>
          <span style={{ ...MONO, fontSize: "0.62rem", color: "var(--text-muted)" }}>resolution note (optional)</span>
          <input value={challenge.resolution} onChange={e => setChallenge(c => ({ ...c, resolution: e.target.value }))} placeholder="resolution" />
        </label>
        <button className="btn-primary" style={{ marginTop: "0.7rem" }} disabled={!!busy || !challenge.challengeId.trim()} onClick={() => postJson("/api/admin/resolve-challenge", { challengeId: challenge.challengeId.trim(), status: challenge.status, resolution: challenge.resolution.trim() || undefined }, "challenge")}>
          {busy === "challenge" ? "Running..." : "Resolve Challenge"}
        </button>
      </div>

      <div style={panelStyle}>
        <p style={{ ...MONO, fontSize: "0.62rem", letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--text-muted)", margin: "0 0 0.8rem" }}>
          Rule Raid
        </p>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.6rem" }}>
          <label>
            <span style={{ ...MONO, fontSize: "0.62rem", color: "var(--text-muted)" }}>raid id</span>
            <input value={raid.raidId} onChange={e => setRaid(r => ({ ...r, raidId: e.target.value }))} placeholder="cuid" />
          </label>
          <label>
            <span style={{ ...MONO, fontSize: "0.62rem", color: "var(--text-muted)" }}>verdict</span>
            <select value={raid.verdict} onChange={e => setRaid(r => ({ ...r, verdict: e.target.value as RaidVerdict }))}>
              <option>UPHELD</option><option>STRUCK</option>
            </select>
          </label>
        </div>
        <button className="btn-primary" style={{ marginTop: "0.7rem" }} disabled={!!busy || !raid.raidId.trim()} onClick={() => postJson("/api/admin/rule-raid", { raidId: raid.raidId.trim(), verdict: raid.verdict }, "raid")}>
          {busy === "raid" ? "Running..." : "Rule Raid"}
        </button>
      </div>

      <div style={{ border: "1px solid var(--border)", padding: "1rem", background: "var(--bg)" }}>
        <p style={{ ...MONO, fontSize: "0.62rem", letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--text-muted)", margin: "0 0 0.6rem" }}>
          Result
        </p>
        <pre style={{ ...MONO, fontSize: "0.68rem", whiteSpace: "pre-wrap", lineHeight: 1.5, color: "var(--text-dim)", margin: 0 }}>
          {result || "Run an admin action to see response payload here."}
        </pre>
      </div>
    </div>
  )
}
