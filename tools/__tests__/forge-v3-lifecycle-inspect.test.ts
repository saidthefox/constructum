import { afterEach, describe, expect, it } from "vitest"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { spawn } from "node:child_process"
import { join } from "node:path"
import { decodeFunctionData, encodeFunctionResult, parseAbi, toFunctionSelector, type Hex } from "viem"

// The real inspector against a fake World Chain node: which claims it relays, which it calls
// stranded, when it asks for a new checkpoint, and how far one run scans.
const root = join(__dirname, "..", "..")
const tsx = join(root, "node_modules", ".bin", "tsx")
const CHECKPOINT = `0x${"1".repeat(40)}`, INGOT = `0x${"2".repeat(40)}`, MOLT = `0x${"3".repeat(40)}`
const REFUSER = `0x${"4".repeat(40)}`, WALLET = `0x${"5".repeat(40)}`
const H = (d: string) => `0x${d.repeat(64)}` as Hex

const abi = parseAbi([
  "function latestSeq() view returns (uint64)",
  "function threshold() view returns (uint8)",
  "function verifiers() view returns (address[])",
  "function recordHeadHashAt(uint64) view returns (bytes32)",
  "function claimRootAt(uint64) view returns (bytes32)",
  "function stateDigestAt(uint64) view returns (bytes32)",
  "function rulesetHashAt(uint64) view returns (bytes32)",
  "function sourceEventUsed(bytes32) view returns (bool)",
  "function onERC721Received(address,address,uint256,bytes) returns (bytes4)",
])
const FORGE = toFunctionSelector("forge((uint64,bytes32,address,bytes32,bytes32,uint128,uint128,uint128),uint64,bytes32[])")

interface Chain { finalized: bigint; code: Record<string, Hex>; getLogs: number }

function fakeNode(chain: Chain): Promise<{ url: string; server: Server }> {
  const server = createServer((req, res) => {
    let body = ""
    req.on("data", chunk => { body += chunk })
    req.on("end", () => {
      const { id, method, params } = JSON.parse(body)
      const reply = (result: unknown) => res.end(JSON.stringify({ jsonrpc: "2.0", id, result }))
      const revert = () => res.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: 3, message: "execution reverted", data: "0x" } }))
      if (method === "eth_chainId") return reply("0x1e0")
      if (method === "eth_getBlockByNumber") {
        return reply({ number: `0x${chain.finalized.toString(16)}`, hash: H("9"), parentHash: H("8"), timestamp: "0x1", transactions: [], logsBloom: null, nonce: null })
      }
      if (method === "eth_getCode") return reply(chain.code[String(params[0]).toLowerCase()] ?? "0x")
      if (method === "eth_getLogs") { chain.getLogs += 1; return reply([]) }
      if (method === "eth_call") {
        const { to, data } = params[0] as { to: string; data: Hex }
        if (data.startsWith(FORGE)) return revert()
        if (to.toLowerCase() === REFUSER) return revert()
        const call = decodeFunctionData({ abi, data })
        const result = (() => {
          switch (call.functionName) {
            case "latestSeq": return 10n
            case "threshold": return 2
            case "verifiers": return [`0x${"a".repeat(40)}`, `0x${"b".repeat(40)}`]
            case "recordHeadHashAt": return H("c")
            case "claimRootAt": return H("d")
            case "stateDigestAt": return H("e")
            case "rulesetHashAt": return H("f")
            case "sourceEventUsed": return false
            case "onERC721Received": return "0x150b7a02"
          }
        })()
        return reply(encodeFunctionResult({ abi, functionName: call.functionName, result } as never))
      }
      res.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: `no ${method}` } }))
    })
  })
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => {
    const address = server.address() as { port: number }
    resolve({ url: `http://127.0.0.1:${address.port}`, server })
  }))
}

const claim = (seq: number, to: string) => ({
  tokenId: String(seq),
  claim: {
    eventSeq: String(seq), eventHash: H(String(seq % 10)), to, manifestHash: H("1"), rulesetHash: H("f"),
    consumedBase: "300000000", yieldBase: "200000000", drossBase: "100000000",
  },
  proof: [H("7")],
})

function candidate(seq: number, previousSeq: number, entries: object[]) {
  return {
    environment: "prod", phase: "candidate", recordHeadSeq: String(seq),
    recordHeadHash: H("c"), claimRoot: H("d"), stateDigest: H("e"), rulesetHash: H("f"),
    deployment: { previousSeq: String(previousSeq) }, tree: { entries },
  }
}

function inspect(url: string, files: Record<string, object>, extra: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "systema-inspect-behaviour-"))
  cleanup.push(dir)
  writeFileSync(join(dir, "deployment-v3.json"), JSON.stringify({
    environment: "prod", chainId: 480, blockNumber: "1", contracts: { checkpoint: CHECKPOINT, ingot: INGOT, molt: MOLT },
  }))
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), JSON.stringify(content))
  return new Promise<{ status: number | null; stdout: string; stderr: string }>(resolve => {
    const child = spawn(tsx, ["tools/forge-v3-lifecycle-inspect.ts", "--environment", "prod", "--output-dir", dir, "--rpc", url, ...extra], { cwd: root })
    let stdout = "", stderr = ""
    child.stdout.on("data", chunk => { stdout += chunk })
    child.stderr.on("data", chunk => { stderr += chunk })
    child.on("close", status => resolve({ status, stdout, stderr }))
  })
}

const cleanup: string[] = []
const servers: Server[] = []
afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true })
  while (servers.length) servers.pop()!.close()
})

describe("Forge V3 lifecycle inspector (behaviour)", () => {
  it("sets a stranded claim aside and still asks for a checkpoint for a new claim", async () => {
    const chain: Chain = { finalized: 500n, code: { [REFUSER]: "0x6080" }, getLogs: 0 }
    const { url, server } = await fakeNode(chain); servers.push(server)
    const result = await inspect(url, {
      "10.json": candidate(10, 0, [claim(8, REFUSER)]),
      "20.json": candidate(20, 10, [claim(8, REFUSER), claim(15, WALLET)]),
      "latest.json": { phase: "candidate", recordHeadSeq: "20" },
    })
    expect(result.status, result.stderr).toBe(0)
    const out = JSON.parse(result.stdout)
    expect(out.checkpoint).toMatchObject({
      action: "attest", candidateSeq: "20", unrelayedEventSeqs: ["15"],
      strandedClaims: [{ eventSeq: "8", recipient: REFUSER, reason: expect.stringContaining("refuses ERC-721") }],
    })
  }, 60_000)

  it("keeps an unexplained revert in the relay list, so the relay fails loudly", async () => {
    const chain: Chain = { finalized: 500n, code: {}, getLogs: 0 }
    const { url, server } = await fakeNode(chain); servers.push(server)
    const result = await inspect(url, {
      "10.json": candidate(10, 0, [claim(8, WALLET)]),
      "latest.json": { phase: "candidate", recordHeadSeq: "10" },
    })
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout).checkpoint).toMatchObject({ action: "relay", unrelayedEventSeqs: ["8"], strandedClaims: [] })
  }, 60_000)

  it("bounds one run's receipt scan and reports how far it got", async () => {
    const chain: Chain = { finalized: 50_000n, code: {}, getLogs: 0 }
    const { url, server } = await fakeNode(chain); servers.push(server)
    const result = await inspect(url, {
      "10.json": candidate(10, 0, []),
      "latest.json": { phase: "published", recordHeadSeq: "10" },
    }, ["--max-scan-blocks", "1000"])
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout).receiptScan).toMatchObject({ fromBlock: "1", throughBlock: "1000" })
    expect(chain.getLogs).toBe(10)
  }, 60_000)
})
