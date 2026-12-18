import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const root = join(__dirname, "..", "..")
const ops = join(root, "tools", "ops")

describe("restored projection parity capability", () => {
  it("loads the restored verifier entrypoint with all runtime imports resolved", () => {
    const result = spawnSync(
      join(root, "node_modules", ".bin", "tsx"),
      [join(root, "tools", "verify-restored-projection-parity.ts")],
      {
        cwd: root,
        encoding: "utf8",
        env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" },
        timeout: 15_000,
      },
    )
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("usage: verify-restored-projection-parity.ts")
    expect(result.stderr).not.toMatch(/does not provide an export|is not a function|Cannot find module/)
  })

  it("keeps the database isolated and requires every parity proof", () => {
    const restore = readFileSync(join(ops, "restore-drill-systema.sh"), "utf8")

    expect(restore).toContain('--name "$PG_CONTAINER" --network none')
    expect(restore).toContain('chmod 0600 "$PG_PROJECTION_SNAPSHOT"')
    // The snapshot is written inside the isolated container and copied out: podman 3.4 truncates a large
    // exec stream at about 230 kB and still succeeds (measured 2026-09-16).
    expect(restore).toContain('"$CONTAINER_BIN" exec "$PG_CONTAINER" sh -ec')
    expect(restore).toContain('"$PG_CONTAINER:/tmp/restored-projections.json" "$PG_PROJECTION_SNAPSHOT"')
    expect(restore).toContain('--environment "$ENVIRONMENT"')
    expect(restore).toContain('--source-database-instance "$SOURCE_DATABASE_INSTANCE"')
    expect(restore).toContain('--snapshot "$PG_PROJECTION_SNAPSHOT"')
    expect(restore).toContain('--record-dir "$RECORD_RESTORED"')
    expect(restore).toContain('--ruleset-root "$ROOT/rulesets"')
    expect(restore).toContain('BEDROCK_MANIFEST="$ROOT/records/systema-bedrock-provenance-v1.json"')
    expect(restore).toContain('BEDROCK_MANIFEST="$ROOT/records/systema-staging-bedrock-provenance-v1.json"')
    expect(restore).toContain('--bedrock-manifest "$BEDROCK_MANIFEST"')
    expect(restore).toContain('.authoritative.everyFamilyCompared == true')
    expect(restore).toContain('.authoritative.retainedRemainders | all(.retained == true)')
    expect(restore).toContain('.ingots.retainedRemainder.retained == true')
    expect(restore).toContain("required=6")
    expect(restore).toContain("required=7")
    expect(restore).toContain("required=8")
    expect(restore).toContain("catch-up-restored-projection.ts")
    expect(restore).toContain('drillImages:{constructum:$constructumImage,chain:$chainImage,postgres:$postgresImage}')
  })

  it("uses an exhaustive SQL allowlist without private identity or signing material", () => {
    const query = readFileSync(join(ops, "restored-projection-snapshot.sql"), "utf8")
    const statements = query.split("\n").filter(line => !line.trimStart().startsWith("--")).join("\n")

    expect(query).toContain("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
    expect(query).toContain("SET LOCAL search_path = pg_catalog")
    expect(query).toContain("SET LOCAL timezone = 'UTC'")
    expect(query).toContain("systema.restored-projection-snapshot.v4")
    for (const family of [
      "entries", "definitions", "edges", "labels", "chainKeys", "agents", "users", "houses",
      "lineages", "judgeVotes", "stakes", "galleryVotes", "challenges", "raids", "holdbacks",
      "nudges", "coherenceFlags", "judgeVoteRevisions", "contributions", "ingots",
      "houseCredentials", "corrections",
    ]) expect(query, family).toContain(`'${family}'`)
    // Amendment 17 Part O item 2.5: the corrections' table crosses through its safe view only, its texts as commitments
    expect(query).toContain("FROM public.systema_diagnostics_correction")
    expect(query).not.toContain("FROM public.correction")
    expect(query).not.toMatch(/'(?:proposed|shown)'/)
    expect(query).toContain("FROM public.systema_diagnostics_house_credential")
    expect(query).not.toContain('FROM public."house_credential"')
    expect(query).not.toContain('WHERE "status" = \'ACTIVE\'')
    expect(query).toContain("'credentialKey'")
    expect(query).not.toContain("'credentialHash'")
    for (const field of ["houseId", "sourceCommitment", "status", "createdAt", "revokedAt"]) {
      expect(query, field).toContain(`'${field}'`)
    }
    expect(statements).not.toMatch(/\bSELECT\s+\*/i)
    const safeViewPicks = statements.match(/pg_temp\.systema_projection_pick\(pg_catalog\.to_jsonb\(v\),/g) ?? []
    expect(safeViewPicks).toHaveLength(31)
    expect(statements.replaceAll("pg_temp.systema_projection_pick(pg_catalog.to_jsonb(v),", ""))
      .not.toMatch(/\b(?:row_to_json|to_jsonb?)\s*\(\s*[A-Za-z_][A-Za-z0-9_]*\s*\)/i)
    expect(statements).not.toContain('FROM public."house_alias"')
    for (const forbidden of [
      '"private_key"', '"hashed_password"', '"key_hash"', '"nullifier"',
      '"plan_ciphertext"', '"response_ciphertext"',
    ]) expect(statements, forbidden).not.toContain(forbidden)
  })

  it("gives live diagnostics exactly the same complete public credential lifecycle", () => {
    const live = readFileSync(join(root, "src", "record", "run-diff.ts"), "utf8")
    const capability = readFileSync(join(root, "src", "record", "diagnostics-capability.ts"), "utf8")
    const migration = readFileSync(join(
      root, "prisma", "migrations", "20260913100000_diagnostics_commitment_views", "migration.sql",
    ), "utf8")
    expect(live).toContain('FROM public."systema_diagnostics_house_credential"`')
    expect(live).not.toContain('FROM public."house_credential"`')
    expect(capability).toContain("credentialKey,houseId,sourceCommitment,status,createdAt,revokedAt")
    expect(migration).toContain("CREATE VIEW public.systema_diagnostics_house_credential")
    expect(migration).toContain("FROM public.house_credential c")
    for (const column of ["credential_hash", "house_id", "source", "status", "created_at", "revoked_at"]) {
      expect(migration, column).toContain(`c.${column}`)
    }
    expect(migration).toContain('AS "credentialKey"')
    expect(migration).toContain('AS "sourceCommitment"')
    expect(migration).not.toMatch(/GRANT SELECT \([^;]*credential_hash[^;]*\) ON TABLE house_credential/i)
    expect(live).not.toContain('public."house_alias"')
    expect(migration).not.toContain('"house_alias"')
  })
})
