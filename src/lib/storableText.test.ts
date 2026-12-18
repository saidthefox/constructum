import { describe, expect, it } from "vitest"
import {
  MAX_PAYLOAD_DEPTH, findUnstorableText, isStorableText, storableDb, storableText, storableValue, unstorableTextRefusal,
} from "./storableText"

const NUL = "bad\u0000text"
const LONE_HIGH = "bad\ud800text"
const LONE_LOW = "bad\udc00text"

describe("text the database can hold", () => {
  it("accepts ordinary text, astral characters and every other control character", () => {
    for (const ok of ["", "plain", "na\u00efve caf\u00e9", "\ud83d\ude00 paired", "tab\tnewline\n", "\u0001\u001f\u007f", "\ufffd"]) {
      expect(isStorableText(ok), JSON.stringify(ok)).toBe(true)
      expect(storableText(ok)).toBe(ok)
    }
  })

  it("names U+0000 and lone surrogates, and substitutes exactly those code units", () => {
    for (const bad of [NUL, LONE_HIGH, LONE_LOW, "\ud800", "\udc00\ud800"]) expect(isStorableText(bad), JSON.stringify(bad)).toBe(false)
    expect(storableText(NUL)).toBe("bad\ufffdtext")
    expect(storableText(LONE_HIGH)).toBe("bad\ufffdtext")
    expect(storableText(LONE_LOW)).toBe("bad\ufffdtext")
    expect(storableText("a\u0000\ud83d\ude00\ud800b")).toBe("a\ufffd\ud83d\ude00\ufffdb")
    expect(storableText("\udc00\ud800")).toBe("\ufffd\ufffd")
  })
})

describe("the door's refusal", () => {
  it("passes an ordinary payload", () => {
    expect(unstorableTextRefusal({ targetType: "ENTRY", targetId: "e1", reasoning: "names nothing", provenance: { sourcesConsulted: ["a", "b"], turn: { n: 1 } } }, "id-1")).toBeNull()
  })

  it("finds the text at any depth, in arrays, and in keys, and never echoes it", () => {
    expect(findUnstorableText({ reasoning: NUL })).toEqual({ path: "payload.reasoning", why: "text" })
    expect(findUnstorableText({ provenance: { sourcesConsulted: ["ok", LONE_HIGH] } })).toEqual({ path: "payload.provenance.sourcesConsulted[1]", why: "text" })
    expect(findUnstorableText({ provenance: { ["k\u0000"]: 1 } })).toEqual({ path: "a key of payload.provenance", why: "text" })
    const refusal = unstorableTextRefusal({ definition: { body: NUL } })!
    expect(refusal).toContain("payload.definition.body")
    expect(isStorableText(refusal)).toBe(true)
    expect(unstorableTextRefusal({}, "id\u0000")).toContain("the idempotency key")
  })

  it("refuses a nesting deeper than any command instead of recursing without bound", () => {
    let deep: unknown = "leaf"
    for (let i = 0; i < 100_000; i++) deep = { a: deep }
    expect(unstorableTextRefusal({ provenance: deep })).toContain(`deeper than ${MAX_PAYLOAD_DEPTH} levels`)
    let shallow: unknown = "leaf"
    for (let i = 0; i < 10; i++) shallow = [shallow]
    expect(unstorableTextRefusal({ provenance: shallow })).toBeNull()
  })
})

describe("storable database arguments", () => {
  it("returns the same reference when nothing needs changing", () => {
    const args = { where: { id: "x" }, data: { body: "fine", at: new Date(0), list: ["a"], n: 1n } }
    expect(storableValue(args)).toBe(args)
  })

  it("copies on write, cleans strings and keys, and leaves non-plain values alone", () => {
    const at = new Date(0)
    const bytes = Buffer.from([0, 1])
    class Sentinel { readonly text = NUL }
    const sentinel = new Sentinel()
    const args = { where: { id: "x" }, data: { body: NUL, at, bytes, sentinel, provenance: { ["k\u0000"]: [LONE_HIGH, 3] } } }
    const out = storableValue(args)
    expect(out).not.toBe(args)
    expect(out.where).toBe(args.where)
    expect(out.data.body).toBe("bad\ufffdtext")
    expect(out.data.at).toBe(at)
    expect(out.data.bytes).toBe(bytes)
    expect(out.data.sentinel).toBe(sentinel)
    expect(out.data.provenance).toEqual({ "k\ufffd": ["bad\ufffdtext", 3] })
    expect(args.data.body).toBe(NUL) // the caller's value is never mutated
  })

  it("wraps model delegates only, binds the client's own machinery, and wraps once", async () => {
    const seen: unknown[] = []
    const client = {
      label: "client",
      flag: { async create(this: unknown, args: unknown) { seen.push(args); return this === client.flag } },
      $queryRaw(this: unknown, text: string) { return [this === client, text] },
    }
    const db = storableDb(client)
    expect(await db.flag.create({ data: { reasoning: NUL } })).toBe(true)
    expect(seen).toEqual([{ data: { reasoning: "bad\ufffdtext" } }])
    expect(db.$queryRaw(NUL)).toEqual([true, NUL])
    expect(db.label).toBe("client")
    expect(storableDb(db)).toBe(db)
    expect(db.flag).toBe(db.flag)
  })
})
