import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ops = join(__dirname, "..", "ops")
const melt = readFileSync(join(ops, "forge-v3-melt-staging.sh"), "utf8")
const lifecycle = readFileSync(join(ops, "forge-v3-lifecycle-staging.sh"), "utf8")
const enableMelt = readFileSync(join(ops, "forge-v3-enable-staging-melt.sh"), "utf8")
const enableAutomation = readFileSync(join(ops, "forge-v3-enable-staging-automation.sh"), "utf8")

describe("Forge V3 staging owner-action automation", () => {
  it("keeps the recipient secret outside the app and accepts only owner-readable modes", () => {
    expect(melt).toContain("STAGING_RECIPIENT_PASSWORD_FILE")
    expect(melt).toContain('password file must have mode 400 or 600')
    expect(enableMelt).toContain('public-addresses')
    expect(enableMelt).toContain('recipient-password')
    expect(enableMelt).toContain('$STATUS_DIR/enabled')
    expect(enableMelt).not.toContain("systema-forge-v3-prod")
    expect(enableMelt).not.toContain("systema-forge-lifecycle-prod")
  })

  it("makes a crash retry observe poured state before requiring a live owner", () => {
    expect(melt.indexOf("poured(uint256)(bool)")).toBeLessThan(melt.indexOf("ownerOf(uint256)(address)"))
    expect(melt).toContain("idempotent replay")
    expect(melt).toContain('replayed:true,transactionHash:null')
  })

  it("accepts only explicit, recipient-bound staging requests and preserves finality admission", () => {
    expect(lifecycle).toContain('systema.forge-v3-staging-melt-request.v1')
    expect(lifecycle).toContain('.owner == $recipient')
    expect(lifecycle).toContain('forge-v3-melt-staging.sh')
    expect(lifecycle).toContain('owner melt submitted; its finalized receipt will be admitted automatically')
    expect(lifecycle).toContain('admit_receipts')
    expect(lifecycle).toContain('rm -f -- "$MELT_READY_FILE"')
    expect(lifecycle).toContain("releaseId:$release")
    expect(enableAutomation).toContain("systema_assert_existing_service_account_shape systema-forge-staging")
    expect(enableAutomation).toContain("systema_require_service_path_topology")
    expect(enableAutomation).toContain('setfacl -m "u:$APP_UID:r-x,m:rwx" "$STATUS_DIR"')
    expect(enableAutomation).toContain('setfacl -m "u:$APP_UID:rwx,m:rwx,d:u:$APP_UID:rwx,d:m:rwx" "$REQUEST_DIR"')
    expect(enableMelt).toContain('status_named_acl" = "user:$APP_UID:r-x"')
    expect(enableMelt).toContain("systema_require_service_path_topology")
  })
})
