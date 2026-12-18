import { ExecutionRevertedError, HttpRequestError } from "viem"
import { describe, expect, it } from "vitest"
import type { CoreState } from "@/core/types"
import {
  FORGE_CHAIN_ID, FORGE_INGOT_CONTRACT, FORGE_MOLT_CONTRACT,
  FORGE_PROOF_V3, FORGE_RECEIPTS_OPEN,
} from "@/core/forge-receipts"
import { FORGE_SIGNER_DISCLOSURE } from "@/lib/forgeDisclosure"
import { readForgeInventory, type ForgeInventoryRow } from "./forgeInventory"

const INGOT = `0x${"1".repeat(40)}`
const MOLT = `0x${"2".repeat(40)}`
const OWNER = `0x${"a".repeat(40)}`
const MANIFEST_HASH = "b".repeat(64)

const state = {
  dials: {
    [FORGE_RECEIPTS_OPEN]: true,
    [FORGE_PROOF_V3]: true,
    [FORGE_CHAIN_ID]: 4801,
    [FORGE_INGOT_CONTRACT]: INGOT,
    [FORGE_MOLT_CONTRACT]: MOLT,
  },
  ingots: {
    "ingot-db-1": {
      id: "ingot-db-1", houseId: "house-1", entityFp: "entity-1", yieldWhole: 7, drossWhole: 1,
      ts: "2026-09-10T00:00:00.000Z", claimTo: OWNER,
    },
  },
} as unknown as CoreState

const EVENT_HASH = `0x${"c".repeat(64)}`
const RULESET_HASH = `0x${"d".repeat(64)}`
const CLAIM_ROOT = `0x${"e".repeat(64)}`
const SOURCE_ID = `0x${"f".repeat(64)}`

const forgeReceipt = {
  pinSeq: "133220", pinDigest: CLAIM_ROOT, sourceId: SOURCE_ID,
  sourceEventSeq: "133218", consumedBase: "800000000", yieldBase: "700000000",
  drossBase: "100000000", sourceEventHash: EVENT_HASH,
  manifestHash: `0x${MANIFEST_HASH}`, rulesetHash: RULESET_HASH,
}

function recordState(status: "SMELTED" | "FORGED" | "MELTED") {
  return {
    ...state,
    ingots: {
      "ingot-db-1": {
        ...state.ingots["ingot-db-1"],
        ...(status === "FORGED" || status === "MELTED" ? { forge: forgeReceipt } : {}),
        ...(status === "MELTED" ? { melt: { by: OWNER } } : {}),
      },
    },
  } as unknown as CoreState
}

const row = (status = "SMELTED"): ForgeInventoryRow => ({
  id: "ingot-db-1",
  serial: 18,
  houseId: "house-1",
  entityFp: "entity-1",
  entityLabel: "Hermes",
  coins: 7n,
  amountBase: "700000000",
  manifest: JSON.stringify({
    smelted: 8,
    dross: { coins: 1 },
    logAtSmelt: { seq: 133218, eventHash: EVENT_HASH.slice(2), rulesetHash: RULESET_HASH.slice(2) },
    lotAccounting: { consumedBase: "800000000" },
  }),
  manifestHash: MANIFEST_HASH,
  claimTo: OWNER,
  status,
  createdAt: new Date("2026-09-10T00:00:00.000Z"),
})

function reader(options: { provenance?: unknown; owner?: string | null; poured?: boolean; balance?: bigint } = {}) {
  return {
    getChainId: async () => 4801,
    getBlock: async ({ blockTag }: { blockTag: "latest" | "finalized" }) => ({ number: blockTag === "latest" ? 200n : 190n }),
    readContract: async (args: Record<string, unknown>) => {
      if (args.functionName === "provenanceOf") return options.provenance ?? null
      if (args.functionName === "ownerOf") return options.owner ?? null
      if (args.functionName === "poured") return options.poured ?? false
      if (args.functionName === "balanceOf") return options.balance ?? 0n
      throw new Error("unexpected read")
    },
  }
}

const provenance = (overrides: Record<string, unknown> = {}) => ({
  eventSeq: 133218n,
  pinSeq: 133220n,
  consumedBase: 800000000n,
  yieldBase: 700000000n,
  drossBase: 100000000n,
  eventHash: EVENT_HASH,
  manifestHash: `0x${MANIFEST_HASH}`,
  rulesetHash: RULESET_HASH,
  claimRoot: CLAIM_ROOT,
  sourceId: SOURCE_ID,
  ...overrides,
})

describe("readForgeInventory", () => {
  it("presents an unminted record ingot as verifying", async () => {
    const result = await readForgeInventory([row()], state, undefined, reader())
    expect(result.chain.available).toBe(true)
    expect(result.ingots[0]).toMatchObject({
      serial: 18, tokenId: "133218", burnedCoins: 8, yieldCoins: 7, drossCoins: 1,
      chainStatus: "UNMINTED", displayStatus: "VERIFYING", provenanceVerified: false,
    })
  })

  it("keeps pre-V3 ingots as record-only without probing a coincidental token id", async () => {
    const historical = { ...row(), claimTo: null }
    const historicalState = {
      ...state,
      ingots: { "ingot-db-1": { ...state.ingots["ingot-db-1"], claimTo: undefined } },
    } as unknown as CoreState
    const live = reader()
    let reads = 0
    // Count token probes only; the checkpoint's signer roster (Law 35g) is read for every inventory.
    live.readContract = async (args: Record<string, unknown>) => {
      if (["provenanceOf", "ownerOf", "poured"].includes(String(args.functionName))) reads++
      return null
    }
    const result = await readForgeInventory([historical], historicalState, undefined, live)
    expect(result.ingots[0]).toMatchObject({ chainStatus: "UNMINTED", displayStatus: "RECORD ONLY" })
    expect(reads).toBe(0)
  })

  it.each([
    ["SMELTED", false, "FORGED", "FINALIZING"],
    ["FORGED", false, "FORGED", "FORGED"],
    ["FORGED", true, "MELTED", "MELT FINALIZING"],
    ["MELTED", true, "MELTED", "MELTED"],
  ] as const)("joins %s record state and poured=%s", async (recordStatus, poured, chainStatus, displayStatus) => {
    const result = await readForgeInventory([row(recordStatus)], recordState(recordStatus), undefined, reader({
      provenance: provenance(), owner: poured ? null : OWNER, poured, balance: 7_000_000_000_000_000_000n,
    }))
    expect(result.ingots[0]).toMatchObject({ chainStatus, displayStatus, provenanceVerified: true })
    expect(result.wallets).toContainEqual({ address: OWNER, moltAtomic: "7000000000000000000", molt: "7" })
  })

  it("makes a provenance disagreement visible and unusable", async () => {
    const result = await readForgeInventory([row("FORGED")], recordState("FORGED"), undefined, reader({
      provenance: provenance({ yieldBase: 600000000n }), owner: OWNER,
    }))
    expect(result.ingots[0].provenanceVerified).toBe(false)
    expect(result.ingots[0].provenanceError).toMatch(/disagrees/)
    expect(result.ingots[0].displayStatus).toBe("MISMATCH")
  })

  it.each([
    ["pin sequence", { pinSeq: 133219n }],
    ["consumed amount", { consumedBase: 900000000n }],
    ["dross amount", { drossBase: 200000000n }],
    ["source event", { eventHash: `0x${"9".repeat(64)}` }],
    ["ruleset", { rulesetHash: `0x${"8".repeat(64)}` }],
    ["claim root", { claimRoot: `0x${"7".repeat(64)}` }],
    ["source id", { sourceId: `0x${"6".repeat(64)}` }],
  ])("checks the admitted receipt's %s against live provenance", async (_label, changed) => {
    const receiptState = {
      ...state,
      ingots: {
        "ingot-db-1": {
          ...state.ingots["ingot-db-1"],
          forge: {
            pinSeq: "133220", pinDigest: CLAIM_ROOT, sourceId: SOURCE_ID,
            sourceEventSeq: "133218", consumedBase: "800000000", yieldBase: "700000000",
            drossBase: "100000000", sourceEventHash: EVENT_HASH,
            manifestHash: `0x${MANIFEST_HASH}`, rulesetHash: RULESET_HASH,
          },
        },
      },
    } as unknown as CoreState
    const result = await readForgeInventory([row("FORGED")], receiptState, undefined, reader({
      provenance: provenance(changed), owner: OWNER,
    }))
    expect(result.ingots[0]).toMatchObject({ provenanceVerified: false, displayStatus: "MISMATCH" })
  })

  it("calls a record-level melt without an on-chain pour a mismatch", async () => {
    const result = await readForgeInventory([row("MELTED")], recordState("MELTED"), undefined, reader({
      provenance: provenance(), owner: OWNER, poured: false,
    }))
    expect(result.ingots[0]).toMatchObject({ chainStatus: "FORGED", displayStatus: "MISMATCH" })
  })

  it("calls a record receipt with no matching chain provenance a mismatch", async () => {
    const result = await readForgeInventory([row("FORGED")], recordState("FORGED"), undefined, reader())
    expect(result.ingots[0]).toMatchObject({ chainStatus: "UNMINTED", displayStatus: "MISMATCH" })
    expect(result.ingots[0].provenanceError).toMatch(/absent/)
  })

  it("reads the actual MOLT recipient from the admitted melt receipt", async () => {
    const buyer = `0x${"9".repeat(40)}`
    const meltedState = {
      ...state,
      ingots: { "ingot-db-1": { ...state.ingots["ingot-db-1"], forge: forgeReceipt, melt: { by: buyer } } },
    } as unknown as CoreState
    const result = await readForgeInventory([row("MELTED")], meltedState, undefined, reader({
      provenance: provenance(), poured: true, balance: 7_000_000_000_000_000_000n,
    }))
    expect(result.ingots[0].moltRecipient).toBe(buyer)
    expect(result.wallets.map(wallet => wallet.address)).toContain(buyer)
  })

  it("discloses the checkpoint's live signer roster, threshold and common control (Law 35g)", async () => {
    const checkpoint = `0x${"c".repeat(40)}`, a = `0x${"a".repeat(40)}`, b = `0x${"b".repeat(40)}`
    const live = reader()
    const base = live.readContract
    live.readContract = async (args: Record<string, unknown>) => {
      if (args.functionName === "checkpointContract") return checkpoint.toUpperCase().replace("0X", "0x")
      if (args.functionName === "verifiers") { expect(args.address).toBe(checkpoint); return [a, b] }
      if (args.functionName === "threshold") return 2
      return base(args)
    }
    const result = await readForgeInventory([row()], state, undefined, live)
    expect(result.chain.checkpoint).toEqual({ contract: checkpoint, roster: [a, b], threshold: 2, control: "one-operator" })
    expect(result.chain.signerDisclosure).toBe(FORGE_SIGNER_DISCLOSURE)
    // The roster is unreadable: say so with null, and still say who holds the keys.
    const blind = await readForgeInventory([row()], state, undefined, reader())
    expect(blind.chain.checkpoint).toBeNull()
    expect(blind.chain.signerDisclosure).toContain("held by one operator")
  })

  it("fails closed when the configured RPC serves another chain", async () => {
    const wrong = { ...reader(), getChainId: async () => 480 }
    const result = await readForgeInventory([row()], state, undefined, wrong)
    expect(result.chain).toMatchObject({ available: false, error: "live Forge chain state is temporarily unavailable" })
    expect(result.ingots[0].displayStatus).toBe("CHAIN UNAVAILABLE")
  })

  it("names an unminted claim STRANDED when its recipient refuses ERC-721, and keeps a wallet VERIFYING", async () => {
    const live = (code: `0x${string}` | undefined, answer: () => Promise<{ data?: `0x${string}` }>) => ({ ...reader(), getCode: async () => code, call: answer })
    const refusing = await readForgeInventory([row()], state, undefined,
      live("0x6080", async () => { throw new ExecutionRevertedError({}) }))
    expect(refusing.ingots[0]).toMatchObject({ chainStatus: "UNMINTED", displayStatus: "STRANDED" })
    expect(refusing.ingots[0].provenanceError).toContain("cannot be forged")
    const wallet = await readForgeInventory([row()], state, undefined, live(undefined, async () => ({})))
    expect(wallet.ingots[0].displayStatus).toBe("VERIFYING")
    const down = await readForgeInventory([row()], state, undefined,
      live("0x6080", async () => { throw new HttpRequestError({ url: "https://rpc.invalid" }) }))
    expect(down.ingots[0].displayStatus).toBe("VERIFYING")
  })
})
