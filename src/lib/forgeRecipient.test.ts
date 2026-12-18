import { describe, expect, it, vi } from "vitest"
import { ExecutionRevertedError, HttpRequestError } from "viem"
import { checkForgeRecipient } from "./forgeRecipient"
import { probeErc721Receiver } from "./erc721Receiver"

const INGOT = `0x${"1".repeat(40)}` as const
const WALLET = `0x${"a".repeat(40)}` as const
const dials = { FORGE_CHAIN_ID: 480, FORGE_INGOT_CONTRACT: INGOT }

function reader(code: `0x${string}` | undefined, answer: () => Promise<{ data?: `0x${string}` }>, chainId = 480) {
  return { getChainId: vi.fn(async () => chainId), getCode: vi.fn(async () => code), call: vi.fn(answer) }
}

describe("ERC-721 receiver probe", () => {
  it("accepts an address with no code without calling it", async () => {
    const r = reader(undefined, async () => { throw new Error("must not be called") })
    expect(await probeErc721Receiver(r, INGOT, WALLET)).toEqual({ accepts: true, kind: "no-code" })
    expect(r.call).not.toHaveBeenCalled()
  })

  it("accepts a contract that answers the ERC-721 selector, asked with the Ingot as caller", async () => {
    const r = reader("0x6080", async () => ({ data: `0x150b7a02${"0".repeat(56)}` }))
    expect(await probeErc721Receiver(r, INGOT, WALLET, 7n)).toEqual({ accepts: true, kind: "receiver" })
    expect(r.call).toHaveBeenCalledWith(expect.objectContaining({ account: INGOT, to: WALLET }))
  })

  it("refuses a contract that reverts or answers something else", async () => {
    const reverts = reader("0x6080", async () => { throw new ExecutionRevertedError({}) })
    expect(await probeErc721Receiver(reverts, INGOT, WALLET)).toMatchObject({ accepts: false })
    const wrong = reader("0x6080", async () => ({ data: "0x" }))
    expect(await probeErc721Receiver(wrong, INGOT, WALLET)).toMatchObject({ accepts: false })
  })

  it("throws, never answers, when the RPC itself fails", async () => {
    const down = reader("0x6080", async () => { throw new HttpRequestError({ url: "https://rpc.invalid" }) })
    await expect(probeErc721Receiver(down, INGOT, WALLET)).rejects.toThrow()
  })
})

describe("Forge recipient door check", () => {
  it("accepts a plain wallet and a receiving contract", async () => {
    expect(await checkForgeRecipient(dials, WALLET, undefined, reader(undefined, async () => ({}))))
      .toEqual({ ok: true, address: WALLET, kind: "no-code" })
    expect(await checkForgeRecipient(dials, WALLET, undefined, reader("0x60", async () => ({ data: "0x150b7a02" }))))
      .toEqual({ ok: true, address: WALLET, kind: "receiver" })
  })

  it("refuses a non-receiver with 409 and says nothing was burned", async () => {
    const result = await checkForgeRecipient(dials, WALLET, undefined, reader("0x60", async () => { throw new ExecutionRevertedError({}) }))
    expect(result).toMatchObject({ ok: false, status: 409 })
    expect(result.ok === false && result.error).toContain("Nothing was burned")
  })

  it("refuses with 503 on any doubt: RPC down, wrong chain, no RPC, no recorded Ingot", async () => {
    const down = reader("0x60", async () => { throw new HttpRequestError({ url: "https://rpc.invalid" }) })
    expect(await checkForgeRecipient(dials, WALLET, undefined, down)).toMatchObject({ ok: false, status: 503 })
    expect(await checkForgeRecipient(dials, WALLET, undefined, reader(undefined, async () => ({}), 4801))).toMatchObject({ ok: false, status: 503 })
    expect(await checkForgeRecipient(dials, WALLET, "")).toMatchObject({ ok: false, status: 503 })
    expect(await checkForgeRecipient({}, WALLET, undefined, reader(undefined, async () => ({})))).toMatchObject({ ok: false, status: 503 })
  })

  it("refuses a malformed or zero address before asking the chain", async () => {
    const r = reader(undefined, async () => ({}))
    for (const bad of [WALLET.toUpperCase(), `0x${"0".repeat(40)}`, "wallet", 7]) {
      expect(await checkForgeRecipient(dials, bad, undefined, r)).toMatchObject({ ok: false, status: 400 })
    }
    expect(r.getCode).not.toHaveBeenCalled()
  })
})
