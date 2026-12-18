import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { queueStagingMeltRequest, queuedStagingMeltTokenIds, stagingMeltExecution } from "./stagingMeltRequest"
import type { ForgeInventoryItem } from "./forgeInventory"

const OWNER = `0x${"a".repeat(40)}`
let root = ""

const item = (): ForgeInventoryItem => ({
  id: "ingot-db-1", serial: 18, tokenId: "133218", sourceSequence: 133218, entity: "Hermes",
  burnedCoins: 8, yieldCoins: 7, drossCoins: 1, recordStatus: "FORGED", chainStatus: "FORGED",
  displayStatus: "FORGED", claimTo: OWNER, owner: OWNER, moltRecipient: null, provenanceVerified: true,
  provenanceError: null, moltYield: 7, vintage: "2026-09-10T00:00:00.000Z",
  manifestHash: "b".repeat(64), manifest: {},
})

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "systema-melt-request-"))
  mkdirSync(join(root, "requests"))
  writeFileSync(join(root, "enabled"), "ready\n")
  process.env.WORLD_SESSION_ISS = "systema-test"
  process.env.FORGE_STAGING_MELT_READY_FILE = join(root, "enabled")
  process.env.FORGE_STAGING_MELT_REQUEST_DIR = join(root, "requests")
  process.env.FORGE_STAGING_RECIPIENT = OWNER
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  delete process.env.WORLD_SESSION_ISS
  delete process.env.FORGE_STAGING_MELT_READY_FILE
  delete process.env.FORGE_STAGING_MELT_REQUEST_DIR
  delete process.env.FORGE_STAGING_RECIPIENT
})

describe("staging melt requests", () => {
  it("advertises wallet execution for World Chain and isolated relay only on test Sepolia", () => {
    expect(stagingMeltExecution(480)).toMatchObject({ mode: "wallet", ready: true })
    expect(stagingMeltExecution(4801)).toMatchObject({ mode: "staging-relay", ready: true })
    process.env.WORLD_SESSION_ISS = "systema"
    expect(stagingMeltExecution(4801)).toMatchObject({ mode: "unavailable", ready: false })
  })

  it("atomically queues one exact owner-bound request and replays it idempotently", () => {
    const first = queueStagingMeltRequest({ item: item(), houseFp: "house-1", requestId: "request-1" })
    const second = queueStagingMeltRequest({ item: item(), houseFp: "house-1", requestId: "request-2" })
    expect(first).toMatchObject({ queued: true, replayed: false })
    expect(second).toMatchObject({ queued: true, replayed: true })
    expect(queuedStagingMeltTokenIds()).toEqual(["133218"])
    expect(JSON.parse(readFileSync(join(root, "requests/133218.json"), "utf8"))).toMatchObject({
      schema: "systema.forge-v3-staging-melt-request.v1", tokenId: "133218", owner: OWNER, house: "house-1",
    })
    expect(readFileSync(join(root, "requests/133218.json"), "utf8").endsWith("\n")).toBe(true)
    expect(readdirSync(join(root, "requests"))).toEqual(["133218.json"])
  })

  it.each([
    ["wrong record state", { recordStatus: "SMELTED" }],
    ["wrong chain state", { chainStatus: "MELTED" }],
    ["unverified provenance", { provenanceVerified: false }],
    ["wrong owner", { owner: `0x${"b".repeat(40)}` }],
  ])("refuses %s", (_label, change) => {
    expect(() => queueStagingMeltRequest({ item: { ...item(), ...change } as ForgeInventoryItem, houseFp: "house-1", requestId: "r" }))
      .toThrow()
  })

  it("does not overwrite a conflicting queued request", () => {
    writeFileSync(join(root, "requests/133218.json"), JSON.stringify({ schema: "wrong", tokenId: "133218" }))
    expect(() => queueStagingMeltRequest({ item: item(), houseFp: "house-1", requestId: "r" })).toThrow(/conflicting/)
  })
})
