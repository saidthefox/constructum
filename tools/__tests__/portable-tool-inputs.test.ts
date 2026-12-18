import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const ROOT = join(__dirname, "..", "..")
const source = (path: string): string => readFileSync(join(ROOT, path), "utf8")

describe("shareable command-line examples and defaults", () => {
  it("requires an explicit record for tools that can otherwise read an installed kingdom", () => {
    const checkpoint = source("tools/checkpoint-digest.ts")
    const provenance = source("tools/verify-coin-provenance.ts")
    const bedrock = source("tools/build-bedrock-provenance.ts")

    for (const text of [checkpoint, provenance, bedrock]) {
      expect(text).not.toContain("/srv/")
    }
    expect(checkpoint).toContain("usage: checkpoint-digest <record-dir>")
    expect(provenance).toContain("--snapshot <genesis-state.json>")
    expect(bedrock).toContain("--genesis-event <events.jsonl>")
  })

  it("keeps operator identity out of active cross-host templates", () => {
    const installer = source("tools/ops/install-mac-prod-witness.sh")
    const witness = source("tools/ops/mac/forge-v3-witness-prod")
    const signer = source("tools/ops/mac/forge-v3-sign-prod")

    for (const text of [installer, witness, signer]) {
      expect(text).toContain("<operator>@")
      expect(text).not.toMatch(/\/Users\/[A-Za-z0-9._-]+/)
    }
  })

  it("requires exact runtime origins instead of probing one installation by default", () => {
    const verifier = source("tools/verify-systema.sh")
    for (const name of ["SYSTEMA_PROD_APP_URL", "SYSTEMA_PROD_WINDOW_URL",
      "SYSTEMA_STAGING_APP_URL", "SYSTEMA_STAGING_WINDOW_URL"]) {
      expect(verifier).toContain(`require_runtime_origin ${name}`)
    }
    expect(verifier).not.toMatch(/SYSTEMA_(?:PROD|STAGING)_(?:APP|WINDOW)_URL:-/)
    expect(verifier).toContain("production and staging app origins must be distinct")
    expect(verifier).toContain("production and staging Window origins must be distinct")
  })
})
