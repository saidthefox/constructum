import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { spawnSync } from "node:child_process"
import { describe, expect, it } from "vitest"

// The deployment script itself and its own guard test live in the systema-contracts repository.
const root = resolve(new URL("../..", import.meta.url).pathname)
const readback = readFileSync(resolve(root, "tools/forge-v3-readback.ts"), "utf8")
const attestPath = resolve(root, "tools/ops/forge-v3-attest-prod.sh")
const attest = readFileSync(attestPath, "utf8")
const attestor = readFileSync(resolve(root, "tools/forge-v3-attest.ts"), "utf8")
const relayPath = resolve(root, "tools/ops/forge-v3-relay-prod.sh")
const relay = readFileSync(relayPath, "utf8")
const calldata = readFileSync(resolve(root, "tools/forge-v3-calldata.ts"), "utf8")

describe("closed Forge V3 production package", () => {
  it("makes the immutable read-back understand mainnet and threshold rosters", () => {
    expect(readback).toContain("chainId: 480,")
    expect(readback).toContain("--verifiers")
    expect(readback).toContain("verifier addresses must be unique")
    expect(readback).toContain("verifier addresses must be sorted ascending")
    expect(readback).toContain("threshold must be a positive integer no greater than the verifier count")
  })

  it("keeps production checkpoint publication explicit and candidate-bound", () => {
    expect(attest).toContain("CONFIRM_PROD_V3_CHECKPOINT")
    expect(attest).toContain("<immutable-candidate-sequence>")
    expect(attest).toContain('.environment == "prod"')
    expect(attest).toContain('.verification.deploymentBindings == true')
    expect(attest).toContain('.tree.entries[].claim|{eventSeq,to,consumedBase,yieldBase,drossBase}')
    expect(attest).toContain('--environment prod')
    // The signer re-derives exactly the candidate's prefix, so a record that moved on cannot block it.
    expect(attest).toContain('--through-seq "$candidate_seq"')
    expect(attestor).toContain("prod: 480")
    expect(attestor).toContain("candidate environment does not match the requested environment")

    const result = spawnSync(attestPath, [], {
      cwd: root,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("<immutable-candidate-sequence>")
  })

  it("relays exactly one deployment-bound production claim only after explicit confirmation", () => {
    expect(calldata).toContain("prod: 480")
    expect(calldata).toContain("candidate environment does not match the requested environment")
    expect(calldata).toContain("deployment-v3.json")
    expect(relay).toContain("CONFIRM_PROD_V3_RELAY")
    expect(relay).toContain('environment == "prod"')
    expect(relay).toContain('.chainId == "480"')
    expect(relay).toContain("Production relayer (former deployer keystore)")
    expect(relay).not.toContain("systema-forge-v3-staging")

    const result = spawnSync(relayPath, [], {
      cwd: root,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("<canonical-smelt-sequence>")
  })
})
