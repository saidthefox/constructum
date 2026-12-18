import { afterEach, describe, expect, it } from "vitest"
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { FORGE_SIGNER_DISCLOSURE } from "../../src/lib/forgeDisclosure"

// Runs the real production lifecycle script against a fake inspector, a fake app (curl) and a
// fake relay, so the bridge's and the relay's behaviour is tested, not just their text.
const root = join(__dirname, "..", "..")
const hasJq = spawnSync("jq", ["--version"]).status === 0
const tx = (digit: string) => `0x${digit.repeat(64)}`
const CHECKPOINT = `0x${"1".repeat(40)}`

interface Harness {
  dir: string
  out: string
  app: string
  run(env?: Record<string, string>): { status: number | null }
  inspection(overrides: { txs?: string[]; through?: string; action?: string; events?: string[]; stranded?: object[]; candidate?: string }): void
  respond(hash: string, status: number, body: object): void
  status(role?: string): Record<string, any>
  calls(): string[]
}

function harness(role: "bridge" | "relay" | "attest" | "observe", mode: "receipts" | "relay" | "full"): Harness {
  const dir = mkdtempSync(join(tmpdir(), "systema-forge-bridge-"))
  const ops = join(dir, "tools", "ops")
  mkdirSync(join(ops, "lib"), { recursive: true })
  mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true })
  copyFileSync(join(root, "tools", "ops", "forge-v3-lifecycle-prod.sh"), join(ops, "forge-v3-lifecycle-prod.sh"))
  writeFileSync(join(ops, "lib", "release-gate.sh"), "systema_require_immutable_release() { :; }\n")
  const out = join(dir, "out"), app = join(dir, "app"), record = join(dir, "record")
  for (const path of [out, app, record]) mkdirSync(path, { recursive: true })
  writeFileSync(join(record, "events.jsonl"), "")
  const exe = (path: string, body: string) => { writeFileSync(path, `#!/usr/bin/env bash\n${body}`); chmodSync(path, 0o755) }
  // tsx: the inspector prints the fixture; the attestation recovery is logged and writes the file.
  exe(join(dir, "node_modules", ".bin", "tsx"), `
case "$1" in
  tools/forge-v3-recover-attestation.ts) seq=\${@: -1}; printf '%s\\n' "$seq" >>"${join(dir, "app")}/recoveries"; printf '{}' >"${join(dir, "out")}/$seq-attestation.json" ;;
  *) cat "${join(dir, "inspection.json")}" ;;
esac
`)
  // curl: read the config from stdin, answer from app/<tx>.{status,json}, log the call.
  mkdirSync(join(dir, "bin"))
  exe(join(dir, "bin", "curl"), `
out=""; while [ $# -gt 0 ]; do [ "$1" = --output ] && out=$2; shift; done
hash=$(grep -o '0x[0-9a-f]\\{64\\}' | head -1)
printf '%s\\n' "$hash" >>"${app}/calls"
if [ -e "${app}/$hash.status" ]; then cp "${app}/$hash.json" "$out"; cat "${app}/$hash.status"
else printf '{"error":"no fake"}' >"$out"; printf 502; fi
`)
  exe(join(ops, "forge-v3-relay-prod.sh"), `
seq=\${@: -1}; printf '%s\\n' "$seq" >>"${app}/relays"
case " \${FAKE_RELAY_FAIL:-} " in *" $seq "*) exit 1 ;; esac
`)
  // attest: log every call; a publication makes the next inspection relay-ready.
  exe(join(ops, "forge-v3-attest-prod.sh"), `
printf '%s\n' "$*" >>"${app}/attests"
case "$1" in --signature-only) ;; *) jq '.checkpoint.action = "relay" | .checkpoint.unrelayedEventSeqs = ["15"]' "${join(dir, "inspection.json")}" >"${join(dir, "inspection.json")}.next" && mv "${join(dir, "inspection.json")}.next" "${join(dir, "inspection.json")}" ;; esac
`)
  const secret = (name: string) => { const p = join(dir, name); writeFileSync(p, "a".repeat(64)); chmodSync(p, 0o600); return p }
  const env = {
    PATH: `${join(dir, "bin")}:${process.env.PATH}`,
    PROD_WITNESS_DIR: out,
    SYSTEMA_PROD_FORGE_RPC_URL: "https://rpc.test",
    SYSTEMA_PROD_APP_URL: "http://127.0.0.1:3000",
    PROD_LIFECYCLE_TOKEN_FILE: secret("token"),
    PROD_RELAYER_PASSWORD_FILE: secret("relayer"),
    PROD_VERIFIER_PASSWORD_FILE: secret("verifier"),
    SYSTEMA_PROD_LIFECYCLE_ROLE: role,
    SYSTEMA_PROD_LIFECYCLE_MODE: mode,
    SYSTEMA_PROD_RECORD_ROOT: record,
    SYSTEMA_RELEASE_ID: "test-release",
  }
  return {
    dir, out, app,
    run: extra => spawnSync("bash", [join(ops, "forge-v3-lifecycle-prod.sh")], { env: { ...env, ...extra } as unknown as NodeJS.ProcessEnv, encoding: "utf8" }),
    inspection: ({ txs = [], through = "100", action = "idle", events = [], stranded = [], candidate }) => writeFileSync(join(dir, "inspection.json"), JSON.stringify({
      schema: "systema.forge-v3-lifecycle-inspection.v1",
      receiptScan: { fromBlock: "1", throughBlock: through, transactionHashes: txs },
      witness: { phase: "published", recordHeadSeq: "10" },
      contracts: { checkpoint: CHECKPOINT, ingot: `0x${"2".repeat(40)}` },
      checkpoint: {
        latestSeq: "10", verifierThreshold: 2, verifierRoster: ["0x1", "0x2"], action, reason: "test",
        candidateSeq: candidate ?? (action === "idle" ? null : "10"), unrelayedEventSeqs: events, strandedClaims: stranded,
      },
    })),
    respond: (hash, status, body) => {
      writeFileSync(join(app, `${hash}.status`), String(status))
      writeFileSync(join(app, `${hash}.json`), JSON.stringify(body))
    },
    status: (r = role) => JSON.parse(readFileSync(join(out, "roles", r, "status.json"), "utf8")),
    calls: () => existsSync(join(app, "calls")) ? readFileSync(join(app, "calls"), "utf8").trim().split("\n") : [],
  }
}

const admitted = (hash: string, logs = 1) => ({
  admitted: "INGOT_FORGED", txHash: hash, ingotId: "ingot:81", seq: 1, replayed: false,
  receipts: Array.from({ length: logs }, (_, index) => ({ admitted: "INGOT_FORGED", logIndex: String(index), ingotId: "ingot:81", seq: index + 1, replayed: false })),
})

const cleanup: string[] = []
afterEach(() => { while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true }) })

describe.skipIf(!hasJq)("production receipt bridge (behaviour)", () => {
  it("sets a permanently refused transaction aside, admits the next, advances, and keeps alerting", () => {
    const h = harness("bridge", "receipts"); cleanup.push(h.dir)
    const bad = tx("a"), good = tx("b")
    h.inspection({ txs: [bad, good] })
    h.respond(bad, 422, { error: "log 3: Melted and Poured logs disagree", permanent: true })
    h.respond(good, 201, admitted(good, 2))
    const result = h.run()
    expect(result.status, readFileSync(join(h.out, "roles", "bridge", "lifecycle.log"), "utf8")).toBe(0)
    expect(h.calls()).toEqual([bad, good])
    const cursor = JSON.parse(readFileSync(join(h.out, "roles", "bridge", "receipt-cursor.json"), "utf8"))
    expect(cursor.lastAdmittedFinalizedBlock).toBe("100")
    const refused = JSON.parse(readFileSync(join(h.out, "roles", "bridge", "refused-receipts.json"), "utf8"))
    expect(refused.transactions).toEqual([expect.objectContaining({ txHash: bad, error: "log 3: Melted and Poured logs disagree" })])
    const status = h.status()
    expect(status.error).toContain(bad)
    expect(status.receipts).toMatchObject({ refusedTransactionHashes: [bad], processedThisRun: 2, newlyAdmittedThisRun: 2 })

    // Next run: the set-aside transaction is offered first; once the app admits it, it clears.
    const next = tx("c")
    h.inspection({ txs: [next], through: "150" })
    h.respond(bad, 201, admitted(bad))
    h.respond(next, 201, admitted(next))
    expect(h.run().status).toBe(0)
    expect(h.calls()).toEqual([bad, good, bad, next])
    expect(h.status().error).toBeNull()
    expect(h.status().receipts.refusedTransactionHashes).toEqual([])
  })

  it("never skips weather: a retryable failure stops the run without moving the cursor", () => {
    const h = harness("bridge", "receipts"); cleanup.push(h.dir)
    const slow = tx("d"), later = tx("e")
    h.inspection({ txs: [slow, later] })
    h.respond(slow, 409, { error: "transaction block 101 is not finalized", permanent: false })
    h.respond(later, 201, admitted(later))
    expect(h.run().status).not.toBe(0)
    expect(h.calls()).toEqual([slow])
    expect(existsSync(join(h.out, "roles", "bridge", "receipt-cursor.json"))).toBe(false)
    expect(h.status().phase).toBe("blocked")
  })

  it("treats an answer without `permanent` (an app from before this change) as weather", () => {
    const h = harness("bridge", "receipts"); cleanup.push(h.dir)
    const old = tx("f")
    h.inspection({ txs: [old] })
    h.respond(old, 502, { error: "transaction carries multiple Smelted logs" })
    expect(h.run().status).not.toBe(0)
    expect(existsSync(join(h.out, "roles", "bridge", "receipt-cursor.json"))).toBe(false)
  })
})

describe.skipIf(!hasJq)("production relay (behaviour)", () => {
  it("tries every checkpointed claim before failing for the ones that did not relay", () => {
    const h = harness("relay", "relay"); cleanup.push(h.dir)
    writeFileSync(join(h.out, "10-attestation.json"), "{}")
    h.inspection({ action: "relay", events: ["11", "12", "13"] })
    const result = h.run({ FAKE_RELAY_FAIL: "12" })
    expect(result.status).not.toBe(0)
    expect(readFileSync(join(h.app, "relays"), "utf8").trim().split("\n")).toEqual(["11", "12", "13"])
    expect(readFileSync(join(h.out, "roles", "relay", "lifecycle.log"), "utf8")).toContain("relay of production claim 12 failed")
  })

  it("publishes stranded claims in the role status without blocking", () => {
    const h = harness("relay", "relay"); cleanup.push(h.dir)
    const stranded = [{ eventSeq: "12", recipient: `0x${"3".repeat(40)}`, reason: "refuses ERC-721" }]
    h.inspection({ stranded })
    expect(h.run().status).toBe(0)
    expect(h.status()).toMatchObject({ phase: "idle", error: null, strandedClaims: stranded })
  })
})

describe.skipIf(!hasJq)("a published checkpoint without its attestation record (behaviour)", () => {
  it("the relay waits instead of failing", () => {
    const h = harness("relay", "relay"); cleanup.push(h.dir)
    h.inspection({ action: "relay", events: ["11"] })
    expect(h.run().status).toBe(0)
    expect(existsSync(join(h.app, "relays"))).toBe(false)
    expect(h.status()).toMatchObject({ phase: "awaiting_relay", error: null, detail: expect.stringContaining("attestation record of checkpoint 10") })
  })

  it("the attest role rebuilds it, keylessly, once per missing checkpoint", () => {
    const h = harness("attest", "full"); cleanup.push(h.dir)
    h.inspection({})
    expect(h.run().status).toBe(0)
    expect(readFileSync(join(h.app, "recoveries"), "utf8").trim()).toBe("10")
    expect(existsSync(join(h.out, "10-attestation.json"))).toBe(true)
    expect(h.run().status).toBe(0)
    expect(readFileSync(join(h.app, "recoveries"), "utf8").trim()).toBe("10")
  })
})

describe.skipIf(!hasJq)("Law 35g disclosure (behaviour)", () => {
  it("the public lifecycle status names the live signer roster, threshold and common control", () => {
    const h = harness("observe", "full"); cleanup.push(h.dir)
    h.inspection({})
    expect(h.run().status).toBe(0)
    const published = JSON.parse(readFileSync(join(h.out, "lifecycle.json"), "utf8"))
    expect(published.checkpointSigners).toEqual({
      contract: CHECKPOINT, roster: ["0x1", "0x2"], threshold: 2, control: "one-operator", disclosure: FORGE_SIGNER_DISCLOSURE,
    })
  })
})

describe.skipIf(!hasJq)("checkpoints on a moving record (behaviour)", () => {
  const candidate = (h: Harness, seq: number, previousSeq = "10") =>
    writeFileSync(join(h.out, `${seq}.json`), JSON.stringify({ phase: "candidate", recordHeadSeq: seq, checkpointDigest: `0x${String(seq).repeat(32)}`, deployment: { previousSeq } }))
  const sign = (h: Harness, seq: number, signer: string) => {
    mkdirSync(join(h.out, "signatures"), { recursive: true })
    writeFileSync(join(h.out, "signatures", `${seq}-${signer}.json`), JSON.stringify({
      schema: "systema.mechanical-witness-signature.v1", environment: "prod", recordHeadSeq: seq,
      checkpointDigest: `0x${String(seq).repeat(32)}`, signer,
    }))
  }
  const attests = (h: Harness) => readFileSync(join(h.app, "attests"), "utf8").trim().split("\n")

  it("publishes the newest earlier candidate both verifiers signed, when the witness has moved on", () => {
    const h = harness("attest", "full"); cleanup.push(h.dir)
    h.inspection({ action: "attest", candidate: "30" })
    candidate(h, 20); candidate(h, 30); candidate(h, 25)
    sign(h, 20, "0xa"); sign(h, 20, "0xb"); sign(h, 25, "0xa"); sign(h, 30, "0xa")
    expect(h.run().status).toBe(0)
    const calls = attests(h)
    expect(calls[0]).toBe("--signature-only 30")
    expect(calls[1]).toMatch(/--signature-file \S*\/20-0xa\.json --signature-file \S*\/20-0xb\.json 20$/)
  })

  it("never publishes an earlier candidate that no longer extends the checkpoint on chain", () => {
    const h = harness("attest", "full"); cleanup.push(h.dir)
    h.inspection({ action: "attest", candidate: "30" })
    candidate(h, 20, "5"); candidate(h, 30)
    sign(h, 20, "0xa"); sign(h, 20, "0xb"); sign(h, 30, "0xa")
    expect(h.run().status).toBe(0)
    expect(attests(h)).toEqual(["--signature-only 30"])
    expect(h.status()).toMatchObject({ phase: "awaiting_cosignature", error: null })
  })
})
