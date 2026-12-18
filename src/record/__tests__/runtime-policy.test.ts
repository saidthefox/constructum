import { afterEach, describe, expect, it } from "vitest"
import { assertRuntimeDialShape, dialDrift, liveDials } from "../liveDials"
import { assertExactRuntimeCut } from "../runtime-binding"
import { databaseInstanceId } from "../../lib/databaseInstance"

describe("live parity runtime binding", () => {
  const expected = { FEATURE_OPEN: true, LIMIT_MILLI: 1000 }
  const envNames = [
    "AMENDMENT_7_ACTIVE", "CONTEST_AGENTS_OPEN", "FORGE_OPEN", "MINT_AGENTS_OPEN",
    "HUMAN_VOICE_OPEN", "HOUSE_AGENT_SLOTS", "HOUSE_HUMAN_SLOTS", "RAID_COALITION_TTL_MS",
    "INCOHERENCE_FLAGGER_FLOOR", "INCOHERENCE_FLAGGER_SHARE", "INCOHERENCE_MIN_ABOVE_MEDIAN",
    "INCOHERENCE_FALSE_FLAG_COST", "CHALLENGE_STAKE",
  ] as const
  const originalEnv = Object.fromEntries(envNames.map(name => [name, process.env[name]]))

  afterEach(() => {
    for (const name of envNames) {
      const value = originalEnv[name]
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })

  it("parses only exact boolean and positive safe-integer environment values", () => {
    for (const name of envNames) delete process.env[name]
    expect(liveDials()).toMatchObject({
      A7_ACTIVE: false,
      CONTEST_AGENTS_OPEN: false,
      FORGE_OPEN: false,
      MINT_AGENTS_OPEN: false,
      HOUSE_AGENT_SLOTS: 1,
      SCREEN_HUMAN_STAKE_MIN_MILLI: 1000,
      HUMAN_RESET_LIMIT: 0,
      HOUSE_HUMAN_SLOTS: 1,
      RAID_COALITION_TTL_MS: 7 * 24 * 3600 * 1000,
    })

    process.env.AMENDMENT_7_ACTIVE = "1"
    process.env.CONTEST_AGENTS_OPEN = "0"
    process.env.FORGE_OPEN = "1"
    process.env.MINT_AGENTS_OPEN = "0"
    process.env.HUMAN_VOICE_OPEN = "1"
    process.env.HOUSE_AGENT_SLOTS = "2"
    process.env.HOUSE_HUMAN_SLOTS = "3"
    process.env.RAID_COALITION_TTL_MS = "600000"
    expect(liveDials()).toMatchObject({
      A7_ACTIVE: true,
      CONTEST_AGENTS_OPEN: false,
      FORGE_OPEN: true,
      MINT_AGENTS_OPEN: false,
      HOUSE_AGENT_SLOTS: 2,
      SCREEN_HUMAN_STAKE_MIN_MILLI: 0,
      HUMAN_RESET_LIMIT: 1,
      HOUSE_HUMAN_SLOTS: 3,
      RAID_COALITION_TTL_MS: 600000,
    })
  })

  it.each(["", "true", "false", " 1", "1 ", "2"])(
    "rejects noncanonical boolean value %j instead of silently disabling a rule",
    value => {
      for (const name of envNames) delete process.env[name]
      process.env.FORGE_OPEN = value
      expect(() => liveDials()).toThrow("FORGE_OPEN must be exactly 0 or 1")
    },
  )

  it.each(["", "0", "-1", "+1", "01", "1.0", "1x", "9007199254740992"])(
    "rejects noncanonical or unsafe integer value %j",
    value => {
      for (const name of envNames) delete process.env[name]
      process.env.HOUSE_AGENT_SLOTS = value
      expect(() => liveDials()).toThrow("HOUSE_AGENT_SLOTS")
    },
  )

  it.each([
    ["INCOHERENCE_FLAGGER_SHARE", "0.0301"],
    ["INCOHERENCE_FLAGGER_SHARE", "0.030"],
    ["INCOHERENCE_FLAGGER_SHARE", "1.01"],
    ["INCOHERENCE_FALSE_FLAG_COST", "2.0004"],
    ["INCOHERENCE_FALSE_FLAG_COST", "2x"],
    ["INCOHERENCE_FLAGGER_FLOOR", "3x"],
    ["INCOHERENCE_MIN_ABOVE_MEDIAN", "2.0"],
    ["CHALLENGE_STAKE", "2.1"],
    ["CHALLENGE_STAKE", "2x"],
  ])("rejects lossy or noncanonical runtime rule %s=%j", (name, value) => {
    for (const envName of envNames) delete process.env[envName]
    process.env[name] = value
    expect(() => liveDials()).toThrow(name)
  })

  it("requires the exact dial roster and scalar types", () => {
    expect(() => assertRuntimeDialShape({ FEATURE_OPEN: false, LIMIT_MILLI: 2000 }, expected)).not.toThrow()
    expect(() => assertRuntimeDialShape({}, expected)).toThrow("does not match this release")
    expect(() => assertRuntimeDialShape({ FEATURE_OPEN: true }, expected)).toThrow("does not match this release")
    expect(() => assertRuntimeDialShape({ ...expected, EXTRA: 1 }, expected)).toThrow("does not match this release")
    expect(() => assertRuntimeDialShape({ FEATURE_OPEN: 1, LIMIT_MILLI: 1000 }, expected)).toThrow("invalid scalar")
    expect(() => assertRuntimeDialShape({ FEATURE_OPEN: true, LIMIT_MILLI: 1.5 }, expected)).toThrow("invalid scalar")
  })

  it("binds the database cursor to the observed app sequence and hash", () => {
    const hash = "a".repeat(64)
    const databaseInstance = "c".repeat(64)
    const runtime = { seq: 7, hash, databaseInstance }
    expect(() => assertExactRuntimeCut({ atSeq: 7, atHash: hash, databaseInstance }, runtime)).not.toThrow()
    expect(() => assertExactRuntimeCut({ atSeq: 6, atHash: hash, databaseInstance }, runtime)).toThrow("do not exactly match")
    expect(() => assertExactRuntimeCut({ atSeq: 7, atHash: "b".repeat(64), databaseInstance }, runtime)).toThrow("do not exactly match")
    expect(() => assertExactRuntimeCut({ atSeq: 7, atHash: hash, databaseInstance: "d".repeat(64) }, runtime)).toThrow("do not exactly match")
  })

  it("treats folded dial type differences as drift", () => {
    expect(dialDrift({ LIMIT: 1000, OPEN: false }, { LIMIT: 1000, OPEN: false })).toEqual([])
    expect(dialDrift({ LIMIT: "1000", OPEN: "false" }, { LIMIT: 1000, OPEN: false })).toEqual([
      { dial: "LIMIT", live: 1000, shadow: "1000" },
      { dial: "OPEN", live: false, shadow: "false" },
    ])
  })

  it("derives a stable opaque database instance binding and rejects malformed metadata", async () => {
    const query = async () => [{ database_name: "systema", postmaster_epoch: "1789282800.123456" }]
    const first = await databaseInstanceId({ $queryRawUnsafe: query } as never)
    const second = await databaseInstanceId({ $queryRawUnsafe: query } as never)
    expect(first).toMatch(/^[0-9a-f]{64}$/)
    expect(second).toBe(first)
    await expect(databaseInstanceId({
      $queryRawUnsafe: async () => [{ database_name: "systema", postmaster_epoch: "not-a-time" }],
    } as never)).rejects.toThrow("identity is unavailable")
  })
})
