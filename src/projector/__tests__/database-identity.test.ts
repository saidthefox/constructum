import { describe, expect, it } from "vitest"
import { assertDatabaseMode, databaseIdentityDigest, readDatabaseIdentity, sameDatabase } from "../database-identity"

const db = (systemIdentifier: string, databaseOid: string, databaseName: string) => ({
  $queryRawUnsafe: async () => [{ systemIdentifier, databaseOid, databaseName }],
})

describe("replay database isolation proof", () => {
  it("uses server identity rather than connection-string spelling", async () => {
    const a = await readDatabaseIdentity(db("730001", "16384", "systema"))
    const alias = await readDatabaseIdentity(db("730001", "16384", "systema"))
    const scratch = await readDatabaseIdentity(db("730001", "16385", "systema_replay"))
    expect(sameDatabase(a, alias)).toBe(true)
    expect(sameDatabase(a, scratch)).toBe(false)
    expect(() => assertDatabaseMode("parity", a, alias)).toThrow("same PostgreSQL database")
    expect(() => assertDatabaseMode("parity", scratch, a)).not.toThrow()
    expect(() => assertDatabaseMode("recovery", alias, a)).not.toThrow()
    expect(() => assertDatabaseMode("recovery", scratch, a)).toThrow("do not resolve to the same")
    expect(databaseIdentityDigest(a)).toMatch(/^[0-9a-f]{64}$/)
  })

  it("fails closed when PostgreSQL does not return one valid identity", async () => {
    await expect(readDatabaseIdentity({ $queryRawUnsafe: async () => [] })).rejects.toThrow("returned 0 rows")
    await expect(readDatabaseIdentity(db("not-a-number", "1", "db"))).rejects.toThrow("invalid")
  })
})
