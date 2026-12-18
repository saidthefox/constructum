import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs"
import { isAbsolute, join, resolve, sep } from "node:path"
import { PrismaClient } from "@prisma/client"
import { databaseInstanceId } from "../src/lib/databaseInstance"

type Environment = "production" | "staging"

interface Arguments {
  environment: Environment
  credentialPath: string
  databasePort: string
}

function argumentsOf(argv: string[]): Arguments {
  const allowed = new Set(["--environment", "--database-url-file", "--database-port"])
  const values = new Map<string, string>()
  if (argv.length !== allowed.size * 2) fail("invalid or incomplete arguments")
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index]
    const value = argv[index + 1]
    if (!allowed.has(name) || !value || value.startsWith("--") || values.has(name)) {
      fail("invalid, duplicate, or incomplete arguments")
    }
    values.set(name, value)
  }
  const environment = values.get("--environment")
  const credentialPath = values.get("--database-url-file")
  const databasePort = values.get("--database-port")
  if ((environment !== "production" && environment !== "staging") || !credentialPath ||
      !databasePort || !/^(?:[1-9][0-9]{0,4})$/.test(databasePort) || Number(databasePort) > 65535) {
    fail("invalid or incomplete arguments")
  }
  return { environment, credentialPath, databasePort }
}

function fail(message: string): never {
  throw new Error(`migration evidence: ${message}`)
}

function readCredential(pathInput: string): string {
  if (!isAbsolute(pathInput)) fail("database URL file path must be absolute")
  const path = resolve(pathInput)
  let componentPath: string = sep
  for (const component of path.split(sep).filter(Boolean)) {
    componentPath = join(componentPath, component)
    try {
      if (lstatSync(componentPath).isSymbolicLink()) fail(`database URL path component is a symlink: ${componentPath}`)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || componentPath === path) throw error
    }
  }
  let fd: number | undefined
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    const stat = fstatSync(fd)
    if (!stat.isFile() || (stat.mode & 0o077) !== 0) {
      fail("database URL file must be a private regular file")
    }
    const bytes = readFileSync(fd, "utf8")
    if (!bytes.endsWith("\n") || bytes.slice(0, -1).includes("\n") || bytes.includes("\r")) {
      fail("database URL file must contain exactly one newline-terminated value")
    }
    return bytes.slice(0, -1)
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("migration evidence:")) throw error
    return fail(`database URL file is unavailable or unsafe: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function validateUrl(value: string, expectedPort: string): void {
  let url: URL
  try { url = new URL(value) }
  catch { fail("database URL is malformed") }
  const parameters = [...url.searchParams.entries()].sort(([left], [right]) => left.localeCompare(right))
  if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || url.port !== expectedPort ||
      decodeURIComponent(url.username) !== "systema_migrator" || !url.password ||
      decodeURIComponent(url.pathname) !== "/systema" || url.hash ||
      JSON.stringify(parameters) !== JSON.stringify([
        ["connection_limit", "1"],
        ["schema", "public"],
      ])) {
    fail("database URL must be the exact loopback, tier-port, single-connection systema_migrator capability")
  }
}

interface MigrationRow {
  id: string
  migration_name: string
  checksum: string
  started_at: Date
  finished_at: Date | null
  rolled_back_at: Date | null
  applied_steps_count: number
}

interface CursorRow {
  seq: number
  event_hash: string
}

async function main(): Promise<void> {
  const { environment, credentialPath, databasePort } = argumentsOf(process.argv.slice(2))
  const releaseId = process.env.SYSTEMA_RELEASE_ID
  if (!releaseId || !/^[0-9a-f]{64}$/.test(releaseId)) {
    fail("usage: SYSTEMA_RELEASE_ID=<sha256> capture-migration-evidence.ts --environment production|staging --database-url-file PATH --database-port PORT")
  }
  const databaseUrl = readCredential(credentialPath)
  validateUrl(databaseUrl, databasePort)
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } })
  try {
    const captured = await prisma.$transaction(async tx => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY")
      const mode = await tx.$queryRawUnsafe<Array<{ transaction_read_only: string }>>("SHOW transaction_read_only")
      if (mode.length !== 1 || mode[0].transaction_read_only !== "on") {
        fail("database transaction did not enter read-only mode")
      }
      const [databaseInstance, cursors, rows] = await Promise.all([
        databaseInstanceId(tx),
        tx.$queryRawUnsafe<CursorRow[]>(
          'SELECT seq, event_hash FROM public."projection_cursor" WHERE name = \'canonical\'',
        ),
        tx.$queryRawUnsafe<MigrationRow[]>(`
          SELECT id, migration_name, checksum, started_at, finished_at, rolled_back_at,
                 applied_steps_count
          FROM public._prisma_migrations
          ORDER BY migration_name ASC, started_at ASC, id ASC
        `),
      ])
      if (cursors.length !== 1 || !Number.isSafeInteger(cursors[0].seq) || cursors[0].seq < 0 ||
          !/^[0-9a-f]{64}$/.test(cursors[0].event_hash)) {
        fail("canonical projection cursor is absent or malformed")
      }
      return { databaseInstance, cursor: cursors[0], rows }
    }, { isolationLevel: "RepeatableRead" })
    const receipt = {
      schema: "systema.migration-parity.v1",
      environment,
      releaseId,
      checkedAt: new Date().toISOString(),
      databaseInstance: captured.databaseInstance,
      projection: { seq: captured.cursor.seq, hash: captured.cursor.event_hash },
      rows: captured.rows.map(row => ({
        id: row.id,
        migrationName: row.migration_name,
        checksum: row.checksum,
        startedAt: row.started_at.toISOString(),
        finishedAt: row.finished_at?.toISOString() ?? null,
        rolledBackAt: row.rolled_back_at?.toISOString() ?? null,
        appliedStepsCount: row.applied_steps_count,
      })),
    }
    process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`)
  } finally {
    await prisma.$disconnect()
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
