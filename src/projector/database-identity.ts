import { createHash } from "node:crypto"

export interface DatabaseIdentity {
  systemIdentifier: string
  databaseOid: string
  databaseName: string
}

export interface DatabaseIdentityReader {
  $queryRawUnsafe(query: string): Promise<unknown>
}

const IDENTITY_SQL = `
  SELECT
    (pg_control_system()).system_identifier::text AS "systemIdentifier",
    d.oid::text AS "databaseOid",
    current_database()::text AS "databaseName"
  FROM pg_database AS d
  WHERE d.datname = current_database()
`

/** Resolve PostgreSQL identity from the server itself. URL equality/inequality is not evidence:
 * aliases, proxies, percent-encoding, and parameters can make two strings name one database. */
export async function readDatabaseIdentity(db: DatabaseIdentityReader): Promise<DatabaseIdentity> {
  const result = await db.$queryRawUnsafe(IDENTITY_SQL)
  if (!Array.isArray(result)) throw new Error("PostgreSQL identity query returned a non-row result")
  const rows = result as DatabaseIdentity[]
  if (rows.length !== 1) throw new Error(`PostgreSQL identity query returned ${rows.length} rows`)
  const identity = rows[0]
  if (!/^\d+$/.test(identity.systemIdentifier) || !/^\d+$/.test(identity.databaseOid) || !identity.databaseName) {
    throw new Error("PostgreSQL identity query returned an invalid cluster/database identity")
  }
  return identity
}

export const sameDatabase = (a: DatabaseIdentity, b: DatabaseIdentity): boolean =>
  a.systemIdentifier === b.systemIdentifier && a.databaseOid === b.databaseOid && a.databaseName === b.databaseName

/** Safe report handle: proves which database was used without printing its potentially sensitive name. */
export const databaseIdentityDigest = (identity: DatabaseIdentity): string =>
  createHash("sha256").update(JSON.stringify(identity)).digest("hex")

export function assertDatabaseMode(
  mode: "parity" | "recovery",
  scratch: DatabaseIdentity,
  reference: DatabaseIdentity,
): void {
  const same = sameDatabase(scratch, reference)
  if (mode === "parity" && same) throw new Error("scratch and reference resolve to the same PostgreSQL database")
  if (mode === "recovery" && !same) throw new Error("recovery scratch and live URLs do not resolve to the same PostgreSQL database")
}
