import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { checkAnchor, createArtifactSource, parsePublicationManifest, readArtifact } from "../systema-verify"

const ROOT = join(__dirname, "..", "..")
const digest = (value: string) => createHash("sha256").update(value).digest("hex")
const stateHash = "a".repeat(64)
const logHash = "b".repeat(64)
const seq = 7
const v2Digest = digest(`${stateHash}|${logHash}|${seq}`)
const temporary: string[] = []

const pin = (overrides: Record<string, unknown> = {}) => ({
  v: 2,
  seq,
  height: 42,
  digest: v2Digest,
  stateHash,
  logHash,
  recipe: "sha256(stateHash|logHash|seq)",
  anchor: { chainId: 480, contract: "0x0EFa83693F6c64683B6E4a601BfB6dcfb6BCc720" },
  ...overrides,
})

function rpcResponses(onChain = v2Digest) {
  return vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x1e0" }), { status: 200 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: `0x${onChain}` }), { status: 200 }))
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true })
})

const publicationManifest = (overrides: Record<string, unknown> = {}) => ({
  v: 1,
  head: { seq: 0, hash: "d".repeat(64), ts: "2026-09-13T00:00:00.000Z" },
  firstSeq: 0,
  segmentEvents: 1000,
  totalEvents: 1,
  genesis: null,
  bedrock: null,
  segments: [],
  tail: { file: "tail.jsonl", fromSeq: 0, toSeq: 0, events: 1, bytes: 1, sha256: "e".repeat(64) },
  pin: null,
  note: "fixture",
  ...overrides,
})

describe("independent anchor verification", () => {
  it("requires both v2 re-derivation and a matching World Chain read", async () => {
    const fetch = rpcResponses()
    vi.stubGlobal("fetch", fetch)
    const result = await checkAnchor(pin(), { stateHash, logHash }, { rpcUrl: "https://rpc.example" })
    expect(result).toEqual({
      failures: 0,
      rederived: true,
      chainChecked: true,
      chainMatched: true,
      legacyV1: false,
    })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it("propagates an unavailable RPC as an operational error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")))
    await expect(checkAnchor(pin(), { stateHash, logHash }, { rpcUrl: "https://rpc.example" }))
      .rejects.toThrow("offline")
  })

  it("fails a required chain check with no valid height", async () => {
    const fetch = rpcResponses()
    vi.stubGlobal("fetch", fetch)
    const result = await checkAnchor(pin({ height: undefined }), { stateHash, logHash }, {
      rpcUrl: "https://rpc.example",
    })
    expect(result.failures).toBe(1)
    expect(result.chainChecked).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })

  it("names explicit local-only mode without pretending the chain was checked", async () => {
    const fetch = rpcResponses()
    vi.stubGlobal("fetch", fetch)
    const result = await checkAnchor(pin(), { stateHash, logHash }, { rpcUrl: null })
    expect(result).toMatchObject({ failures: 0, rederived: true, chainChecked: false, chainMatched: false })
    expect(fetch).not.toHaveBeenCalled()
  })

  it("can compare a legacy v1 claim on-chain but never calls it re-derived", async () => {
    const legacyDigest = "c".repeat(64)
    vi.stubGlobal("fetch", rpcResponses(legacyDigest))
    const result = await checkAnchor(pin({ v: 1, digest: legacyDigest }), { stateHash, logHash }, {
      rpcUrl: "https://rpc.example",
    })
    expect(result).toMatchObject({
      failures: 0,
      legacyV1: true,
      rederived: false,
      chainChecked: true,
      chainMatched: true,
    })
  })
})

describe("verifier CLI entry boundary", () => {
  const run = (args: string[], env: Record<string, string> = {}) => spawnSync(
    join(ROOT, "node_modules", ".bin", "tsx"),
    [join(ROOT, "tools", "systema-verify.ts"), ...args],
    { encoding: "utf8", env: { ...process.env, ...env } },
  )

  it("cannot be disabled by inherited test-control environment variables", () => {
    for (const env of [{ VITEST: "1" }, { SYSTEMA_VERIFY_NO_AUTORUN: "1" }] as Record<string, string>[]) {
      const result = run(["/definitely/absent/systema-record", "--no-chain"], env)
      expect(result.status).toBe(2)
      expect(result.stdout + result.stderr).toContain("error:")
    }
  }, 15_000)

  it("rejects missing, conflicting, duplicate, and unknown options", () => {
    expect(run(["record", "--rpc"]).status).toBe(2)
    expect(run(["record", "--no-chain", "--rpc", "https://rpc.example"]).status).toBe(2)
    expect(run(["record", "--no-chain", "--no-chain"]).status).toBe(2)
    expect(run(["record", "--unknown"]).status).toBe(2)
  }, 15_000)
})

describe("publication artifact boundary", () => {
  it("validates the exact supported manifest layout before following artifact names", () => {
    expect(parsePublicationManifest(publicationManifest())).toMatchObject({ totalEvents: 1, firstSeq: 0 })
    expect(() => parsePublicationManifest(publicationManifest({ unexpected: true })))
      .toThrow(/unsupported field/)
    expect(() => parsePublicationManifest(publicationManifest({
      tail: { file: "../outside", fromSeq: 0, toSeq: 0, events: 1, bytes: 1, sha256: "e".repeat(64) },
    }))).toThrow(/tail\.file/)
    expect(() => parsePublicationManifest(publicationManifest({ totalEvents: 2 })))
      .toThrow(/contiguous cut/)
  })

  it("admits a research snapshot only under a supported schema and that schema's own file name", () => {
    const base = publicationManifest() as { head: { seq: number } }
    const research = (schema: string, file: string) => publicationManifest({
      research: { file, schema, bytes: 10, sha256: "f".repeat(64), headSeq: base.head.seq, stateHash: "a".repeat(64) },
    })
    expect(parsePublicationManifest(research("systema.research-snapshot.v1", "research-v1.json")).research)
      .toMatchObject({ file: "research-v1.json", schema: "systema.research-snapshot.v1" })
    expect(parsePublicationManifest(research("systema.research-snapshot.v2", "research-v2.json")).research)
      .toMatchObject({ file: "research-v2.json", schema: "systema.research-snapshot.v2" })
    expect(() => parsePublicationManifest(research("systema.research-snapshot.v2", "research-v1.json"))).toThrow(/research\.file/)
    expect(() => parsePublicationManifest(research("systema.research-snapshot.v1", "research-v2.json"))).toThrow(/research\.file/)
    expect(() => parsePublicationManifest(research("systema.research-snapshot.v3", "research-v3.json"))).toThrow(/unsupported schema/)
  })

  it("rejects HTTP publication origins and local symlink roots or artifacts", async () => {
    expect(() => createArtifactSource("http://records.example/systema" )).toThrow(/HTTPS/)
    const root = mkdtempSync(join(tmpdir(), "systema-verify-source-"))
    const outside = mkdtempSync(join(tmpdir(), "systema-verify-outside-"))
    temporary.push(root, outside)
    writeFileSync(join(outside, "artifact"), "outside")
    symlinkSync(join(outside, "artifact"), join(root, "tail.jsonl"))
    const source = createArtifactSource(root)
    await expect(readArtifact(source, "tail.jsonl")).rejects.toThrow(/regular file/)
    const rootLink = `${root}-link`
    symlinkSync(root, rootLink)
    temporary.push(rootLink)
    expect(() => createArtifactSource(rootLink)).toThrow(/not a symlink/)
  })

  it("pins remote reads to one HTTPS origin with redirects disabled and a byte ceiling", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }))
    vi.stubGlobal("fetch", fetch)
    const source = createArtifactSource("https://records.example/systema/prod")
    await expect(readArtifact(source, "manifest.json", 8)).resolves.toEqual(Buffer.from("ok"))
    expect(fetch).toHaveBeenCalledWith(
      new URL("https://records.example/systema/prod/manifest.json"),
      expect.objectContaining({ redirect: "error", signal: expect.any(AbortSignal) }),
    )
    fetch.mockResolvedValueOnce(new Response("too large", { status: 200 }))
    await expect(readArtifact(source, "manifest.json", 2)).rejects.toThrow(/safety limit/)
  })

  it("lets a slow but progressing download finish and aborts only a stalled one", async () => {
    const source = createArtifactSource("https://records.example/systema/prod")
    const trickle = (chunks: number, gapMs: number, hangAfter?: number) => new ReadableStream<Uint8Array>({
      async start(controller) {
        for (let i = 0; i < chunks; i++) {
          if (hangAfter !== undefined && i === hangAfter) return
          await new Promise(resolve => setTimeout(resolve, gapMs))
          controller.enqueue(new Uint8Array([97]))
        }
        controller.close()
      },
    })
    const fetch = vi.fn().mockImplementation(async (_url: URL, init: RequestInit) => {
      const body = trickle(8, 40)
      init.signal?.addEventListener("abort", () => body.cancel().catch(() => undefined))
      return new Response(body, { status: 200 })
    })
    vi.stubGlobal("fetch", fetch)
    await expect(readArtifact(source, "genesis-state.json", 1024, false, { stallMs: 150, totalMs: 5_000 }))
      .resolves.toEqual(Buffer.from("aaaaaaaa"))

    fetch.mockImplementationOnce(async () => new Response(trickle(8, 10, 2), { status: 200 }))
    await expect(readArtifact(source, "genesis-state.json", 1024, false, { stallMs: 150, totalMs: 5_000 }))
      .rejects.toThrow(/no data received for 150 ms/)
  })

  it("applies the byte ceiling to decoded bytes when the response is content-encoded", async () => {
    const fetch = vi.fn().mockImplementation(async () => new Response("decoded body", {
      status: 200,
      headers: { "content-encoding": "gzip", "content-length": "4" },
    }))
    vi.stubGlobal("fetch", fetch)
    const source = createArtifactSource("https://records.example/systema/prod")
    await expect(readArtifact(source, "genesis-state.json", 64)).resolves.toEqual(Buffer.from("decoded body"))
    await expect(readArtifact(source, "genesis-state.json", 4)).rejects.toThrow(/safety limit/)
  })
})

