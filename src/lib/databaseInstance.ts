import { createHash } from "node:crypto"
import type { Prisma, PrismaClient } from "@prisma/client"

type IdentityClient = Pick<PrismaClient, "$queryRawUnsafe"> | Pick<Prisma.TransactionClient, "$queryRawUnsafe">

/** Bind two independently credentialed connections to one running PostgreSQL instance without
 * publishing host topology or a credential. The postmaster start time changes on every database
 * restart and cannot be copied with a database snapshot; the name prevents cross-database reuse. */
export async function databaseInstanceId(client: IdentityClient): Promise<string> {
  const rows = await client.$queryRawUnsafe<Array<{
    database_name: string
    postmaster_epoch: string
  }>>("SELECT current_database() AS database_name, extract(epoch FROM pg_postmaster_start_time())::text AS postmaster_epoch")
  const row = rows[0]
  if (rows.length !== 1 || !row?.database_name || !row.postmaster_epoch ||
      !/^[0-9]+(?:\.[0-9]+)?$/.test(row.postmaster_epoch)) {
    throw new Error("database instance identity is unavailable")
  }
  return createHash("sha256")
    .update(`systema.database-instance.v1\0${row.database_name}\0${row.postmaster_epoch}`)
    .digest("hex")
}
