import { afterEach, describe, expect, it } from "vitest"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { spawn } from "node:child_process"
import { join } from "node:path"
import {
  decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionData, encodeFunctionResult,
  parseAbi, parseAbiParameters, type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { checkpointTypedData } from "../../contracts/tools/forge-v3-proof.mjs"

// The real recovery tool against a fake World Chain node holding one real, two-of-two-signed
// checkpoint transaction whose attestation file was never written.
const root = join(__dirname, "..", "..")
const tsx = join(root, "node_modules", ".bin", "tsx")
const CHECKPOINT = `0x${"1".repeat(40)}` as const
const H = (d: string) => `0x${d.repeat(64)}` as Hex
const SEQ = 20n
const TX = H("7"), BLOCK = 1_234n
const abi = parseAbi([
  "function threshold() view returns (uint8)",
  "function verifiers() view returns (address[])",
  "function recordHeadHashAt(uint64) view returns (bytes32)",
  "function claimRootAt(uint64) view returns (bytes32)",
  "function stateDigestAt(uint64) view returns (bytes32)",
  "function rulesetHashAt(uint64) view returns (bytes32)",
  "function checkpoint(uint64 seq,bytes32 recordHeadHash,bytes32 claimRoot,bytes32 stateDigest,bytes32 rulesetHash,bytes[] signatures)",
  "event Checkpointed(uint64 indexed seq, bytes32 indexed recordHeadHash, bytes32 indexed claimRoot, bytes32 stateDigest, bytes32 rulesetHash, uint8 signatures, uint64 configurationNonce)",
])
const accounts = [
  privateKeyToAccount(`0x${"0".repeat(63)}1`),
  privateKeyToAccount(`0x${"0".repeat(63)}2`),
].sort((a, b) => a.address.toLowerCase() < b.address.toLowerCase() ? -1 : 1)
const roster = accounts.map(account => account.address.toLowerCase())

const deployment = {
  chainId: "480", checkpointContract: CHECKPOINT, configurationNonce: "1", verifierSetHash: H("a"),
  previousSeq: "10", previousRecordHeadHash: H("b"), previousClaimRoot: H("c"),
}
const pins = { recordHeadHash: H("d"), claimRoot: H("e"), stateDigest: H("f"), rulesetHash: H("9") }
const digest = checkpointTypedData({ ...deployment, recordGenesisHash: H("2"), seq: String(SEQ), ...pins }).digest as Hex
const candidate = {
  environment: "prod", phase: "candidate", recordHeadSeq: Number(SEQ), recordGenesisHash: H("2"),
  ...pins, checkpointDigest: digest, deployment, tree: { entries: [] },
}

async function chainFixture(options: { signers?: typeof accounts } = {}) {
  const signatures = await Promise.all((options.signers ?? accounts).map(account => account.sign({ hash: digest })))
  const input = encodeFunctionData({
    abi, functionName: "checkpoint",
    args: [SEQ, pins.recordHeadHash, pins.claimRoot, pins.stateDigest, pins.rulesetHash, signatures],
  })
  const log = {
    address: CHECKPOINT,
    topics: encodeEventTopics({ abi, eventName: "Checkpointed", args: { seq: SEQ, recordHeadHash: pins.recordHeadHash, claimRoot: pins.claimRoot } }),
    data: encodeAbiParameters(parseAbiParameters("bytes32, bytes32, uint8, uint64"), [pins.stateDigest, pins.rulesetHash, signatures.length, 1n]),
    blockNumber: `0x${BLOCK.toString(16)}`, blockHash: H("4"), transactionHash: TX, transactionIndex: "0x0", logIndex: "0x0", removed: false,
  }
  return { input, log }
}

function fakeNode(fixture: Awaited<ReturnType<typeof chainFixture>>, seen: { getLogs: number }): Promise<{ url: string; server: Server }> {
  const server = createServer((req, res) => {
    let body = ""
    req.on("data", chunk => { body += chunk })
    req.on("end", () => {
      const { id, method, params } = JSON.parse(body)
      const reply = (result: unknown) => res.end(JSON.stringify({ jsonrpc: "2.0", id, result }))
      const block = (n: bigint) => ({ number: `0x${n.toString(16)}`, hash: H("4"), parentHash: H("3"), timestamp: "0x6762a000", transactions: [], logsBloom: null, nonce: null })
      switch (method) {
        case "eth_chainId": return reply("0x1e0")
        case "eth_getBlockByNumber": return reply(params[0] === "finalized" ? block(2_000n) : block(BigInt(params[0])))
        case "eth_getTransactionReceipt":
          return reply(params[0] === TX ? {
            transactionHash: TX, blockHash: H("4"), blockNumber: `0x${BLOCK.toString(16)}`, status: "0x1", logs: [fixture.log],
            from: `0x${"6".repeat(40)}`, to: CHECKPOINT, gasUsed: "0x1", cumulativeGasUsed: "0x1", effectiveGasPrice: "0x1",
            contractAddress: null, logsBloom: `0x${"0".repeat(512)}`, type: "0x2", transactionIndex: "0x0",
          } : null)
        case "eth_getTransactionByHash":
          return reply({ hash: TX, input: fixture.input, to: CHECKPOINT, from: `0x${"6".repeat(40)}`, blockNumber: `0x${BLOCK.toString(16)}`, blockHash: H("4"), nonce: "0x0", gas: "0x1", value: "0x0", type: "0x0", gasPrice: "0x1", transactionIndex: "0x0", v: "0x1b", r: H("1"), s: H("1") })
        case "eth_getLogs": {
          seen.getLogs += 1
          const from = BigInt(params[0].fromBlock), to = BigInt(params[0].toBlock)
          return reply(from <= BLOCK && BLOCK <= to ? [fixture.log] : [])
        }
        case "eth_call": {
          const call = decodeFunctionData({ abi, data: params[0].data })
          const result = ({
            threshold: 2, verifiers: accounts.map(account => account.address),
            recordHeadHashAt: pins.recordHeadHash, claimRootAt: pins.claimRoot, stateDigestAt: pins.stateDigest, rulesetHashAt: pins.rulesetHash,
          } as Record<string, unknown>)[call.functionName]
          return reply(encodeFunctionResult({ abi, functionName: call.functionName, result } as never))
        }
      }
      res.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: `no ${method}` } }))
    })
  })
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, server })))
}

function recover(url: string, files: Record<string, object>) {
  const dir = mkdtempSync(join(tmpdir(), "systema-recover-attestation-"))
  cleanup.push(dir)
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), `${JSON.stringify(content, null, 2)}\n`)
  return new Promise<{ status: number | null; stdout: string; stderr: string; dir: string }>(resolve => {
    const child = spawn(tsx, ["tools/forge-v3-recover-attestation.ts", "--environment", "prod", "--output-dir", dir, "--rpc", url, "--seq", String(SEQ)], { cwd: root })
    let stdout = "", stderr = ""
    child.stdout.on("data", chunk => { stdout += chunk })
    child.stderr.on("data", chunk => { stderr += chunk })
    child.on("close", status => resolve({ status, stdout, stderr, dir }))
  })
}

const cleanup: string[] = []
const servers: Server[] = []
afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true })
  while (servers.length) servers.pop()!.close()
})

describe("Forge V3 attestation recovery (behaviour)", () => {
  it("rebuilds the attestation from the attestor's hint, field for field, and marks latest published", async () => {
    const seen = { getLogs: 0 }
    const { url, server } = await fakeNode(await chainFixture(), seen); servers.push(server)
    const result = await recover(url, {
      [`${SEQ}.json`]: candidate,
      "latest.json": { phase: "candidate", recordHeadSeq: Number(SEQ), receipt: `/api/witness/${SEQ}` },
      [`${SEQ}-publication.json`]: { recordHeadSeq: Number(SEQ), checkpointContract: CHECKPOINT, transactionHash: TX },
    })
    expect(result.status, result.stderr).toBe(0)
    expect(seen.getLogs).toBe(0)
    const attestation = JSON.parse(readFileSync(join(result.dir, `${SEQ}-attestation.json`), "utf8"))
    expect(Object.keys(attestation)).toEqual([
      "schema", "environment", "chainId", "checkpointContract", "signer", "signers", "signatures", "recordHeadSeq",
      "recordHeadHash", "claimRoot", "stateDigest", "rulesetHash", "checkpointDigest", "transactionHash", "blockNumber",
      "blockHash", "publishedAt",
    ])
    expect(attestation).toMatchObject({
      schema: "systema.mechanical-witness-attestation.v1", environment: "prod", chainId: "480",
      checkpointContract: CHECKPOINT, signer: null, signers: roster, signatures: 2, recordHeadSeq: 20,
      ...pins, checkpointDigest: digest, transactionHash: TX, blockNumber: "1234", blockHash: H("4"),
    })
    expect(JSON.parse(readFileSync(join(result.dir, "latest.json"), "utf8"))).toMatchObject({
      phase: "published", transactionHash: TX, blockNumber: "1234", attestation: `/api/witness/${SEQ}/attestation`,
    })
  }, 60_000)

  it("finds the transaction by its Checkpointed log when there is no hint", async () => {
    const seen = { getLogs: 0 }
    const { url, server } = await fakeNode(await chainFixture(), seen); servers.push(server)
    const result = await recover(url, {
      [`${SEQ}.json`]: candidate,
      "10-attestation.json": { blockNumber: "1000" },
    })
    expect(result.status, result.stderr).toBe(0)
    expect(seen.getLogs).toBe(3)
    expect(existsSync(join(result.dir, `${SEQ}-attestation.json`))).toBe(true)
  }, 60_000)

  it("refuses a transaction whose signatures do not recover to the live verifiers over the candidate's digest", async () => {
    const outsider = privateKeyToAccount(`0x${"0".repeat(63)}3`)
    const { url, server } = await fakeNode(await chainFixture({ signers: [outsider] }), { getLogs: 0 }); servers.push(server)
    const result = await recover(url, {
      [`${SEQ}.json`]: candidate,
      [`${SEQ}-publication.json`]: { recordHeadSeq: Number(SEQ), checkpointContract: CHECKPOINT, transactionHash: TX },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("does not recover to a live verifier")
    expect(existsSync(join(result.dir, `${SEQ}-attestation.json`))).toBe(false)
  }, 60_000)

  it("leaves an existing attestation alone", async () => {
    const { url, server } = await fakeNode(await chainFixture(), { getLogs: 0 }); servers.push(server)
    const result = await recover(url, { [`${SEQ}.json`]: candidate, [`${SEQ}-attestation.json`]: { kept: true } })
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(readFileSync(join(result.dir, `${SEQ}-attestation.json`), "utf8"))).toEqual({ kept: true })
  }, 60_000)
})
