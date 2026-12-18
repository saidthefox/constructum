import { describe, expect, it } from "vitest"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { spawnSync } from "node:child_process"
import { join } from "node:path"

const root = join(__dirname, "..", "..")
const ops = join(root, "tools", "ops")
const inspector = readFileSync(join(root, "tools", "forge-v3-lifecycle-inspect.ts"), "utf8")
const lifecycle = readFileSync(join(ops, "forge-v3-lifecycle-prod.sh"), "utf8")
const observer = readFileSync(join(ops, "forge-v3-witness-run.sh"), "utf8")
const witness = readFileSync(join(root, "tools", "forge-v3-witness.ts"), "utf8")
const enable = readFileSync(join(ops, "forge-v3-enable-prod-witness.sh"), "utf8")
const configure = readFileSync(join(ops, "forge-v3-configure-prod-lifecycle.sh"), "utf8")
const service = readFileSync(join(ops, "systemd", "systema-forge-lifecycle-prod.service"), "utf8")
const bridgeService = readFileSync(join(ops, "systemd", "systema-forge-receipts-prod.service"), "utf8")
const attestService = readFileSync(join(ops, "systemd", "systema-forge-attest-prod.service"), "utf8")
const relayService = readFileSync(join(ops, "systemd", "systema-forge-relay-prod.service"), "utf8")
const timer = readFileSync(join(ops, "systemd", "systema-forge-lifecycle-prod.timer"), "utf8")
const witnessTimer = readFileSync(join(ops, "systemd", "systema-forge-witness-prod.timer"), "utf8")
const attestor = readFileSync(join(root, "tools", "forge-v3-attest.ts"), "utf8")
const rotation = readFileSync(join(root, "tools", "forge-v3-rotate-verifiers.ts"), "utf8")

describe("Forge V3 production witness lifecycle", () => {
  it("uses one environment-bound finalized-chain inspector for staging and production", () => {
    expect(inspector).toContain("prod: {")
    expect(inspector).toContain("chainId: 480,")
    expect(inspector).toContain("candidate.environment !== environment")
    expect(inspector).not.toContain("automated lifecycle inspector is staging-only")
  })

  it("defaults to observation and exposes each stronger authority separately", () => {
    expect(lifecycle).toContain("policy=${policy:-observe}")
    expect(lifecycle).toContain("observe) policy_rank=0")
    expect(lifecycle).toContain("receipts) policy_rank=1")
    expect(lifecycle).toContain("relay) policy_rank=2")
    expect(lifecycle).toContain("full) policy_rank=3")
    expect(lifecycle).toContain('checkpointPublication:($role == "attest" and $policy == "full")')
    expect(lifecycle).toContain("ownerActions:false")
    expect(lifecycle).not.toContain("forge-v3-melt-staging.sh")
  })

  it("does not skip receipts merely observed while admission authority is dark", () => {
    expect(lifecycle).toContain("--last-scanned-block \"$last_admitted\"")
    expect(lifecycle).toContain('if [ "$role" = "bridge" ] && [ "$policy_rank" -ge 1 ]')
    expect(lifecycle.indexOf("last_admitted=$through")).toBeGreaterThan(lifecycle.indexOf("admit_receipts()"))
    expect(lifecycle).toContain("pendingTransactionHashes:$pending")
    expect(configure).toContain('"$OUTPUT/roles/bridge/status.json"')
    expect(configure).toContain('"$OUTPUT/roles/observe/status.json"')
    expect(configure).toContain("map(tonumber) | max | tostring")
    expect(configure).not.toContain('"$OUTPUT/lifecycle.json" 2>/dev/null || printf 0')
  })

  it("keeps the public observer running and bootstraps the receipt cursor alone on promotion", () => {
    // Only the observe role publishes lifecycle.json, and the watchdog requires it in every mode.
    expect(configure).not.toContain("disable --now systema-forge-lifecycle-prod.timer")
    const promotion = configure.slice(configure.indexOf('write_policy "$mode"'))
    expect(promotion).toContain("sudo systemctl enable --now systema-forge-lifecycle-prod.timer")
    const bridge = promotion.indexOf("sudo systemctl start systema-forge-receipts-prod.service")
    expect(bridge).toBeGreaterThan(promotion.indexOf('sudo systemctl enable "${units[@]}"'))
    expect(promotion.indexOf('sudo systemctl start "${units[@]}"')).toBeGreaterThan(bridge)
    expect(promotion).not.toContain('enable --now "${units[@]}"')
  })

  it("leaves the last complete proof in place while a run is still working", () => {
    // A run takes minutes. Publishing its in-flight phases into latest.json left every reader —
    // watchdog, attestor, calldata builder, public Window copy — looking at an incomplete document
    // for the whole run, and the watchdog paged for a witness that was merely working (2026-09-18).
    expect(witness).toContain('const name = target === "latest" ? "latest.json" : "progress.json"')
    expect(witness).toMatch(/publishProgress\(\s*options,\s*"observing"/)
    // Only a finished summary and an outright failure may replace latest.json.
    expect(witness).toMatch(/}, "latest"\)/)
    expect(witness).toContain('replaceDurableFile(join(options.outputDir, "latest.json"), `${JSON.stringify(summary, null, 2)}')
    const progressCalls = witness.match(/publishProgress\(\s*(options|activeOptions),\s*"[a-z]+"/g) ?? []
    expect(progressCalls.length).toBeGreaterThan(3)
    expect(witness).not.toContain('replaceDurableFile(join(options.outputDir, "latest.json"), `${JSON.stringify(activeProgress')
    // The runner records the head it found unchanged, so a quiet kingdom is not a stale witness.
    expect(observer).toContain("systema.mechanical-witness-check.v1")
    expect(observer).toContain('mv -f "$checked.tmp.$$" "$checked"')
  })

  it("keeps irreversible calls candidate-bound and behind the intended policy", () => {
    expect(lifecycle).toContain('if [ "$policy_rank" -lt 3 ]')
    expect(lifecycle).toContain("CONFIRM_PROD_V3_CHECKPOINT=publish-derived-candidate")
    expect(lifecycle).toContain('if [ "$policy_rank" -lt 2 ]')
    expect(lifecycle).toContain("CONFIRM_PROD_V3_RELAY=relay-checkpointed-claim")
    expect(configure).toContain("live contract threshold still governs publication")
    expect(configure).toContain("full mode requires the live two-of-two DL380 + Mac verifier policy")
    expect(lifecycle).toContain("full production lifecycle requires the live two-of-two verifier policy")
    expect(configure).toContain("production app has not exposed the correctly authenticated receipt bridge")
  })

  it("collects independently recoverable signatures before a threshold checkpoint", () => {
    expect(lifecycle).toContain("CONFIRM_PROD_V3_CHECKPOINT=sign-derived-candidate")
    expect(lifecycle).toContain("awaiting_cosignature")
    expect(lifecycle).toContain("verifierThreshold")
    expect(attestor).toContain("--signature-only")
    expect(attestor).toContain("orderCheckpointSignatures")
    expect(attestor).toContain("signature from unrecognized verifier")
    expect(rotation).toContain("exactly two distinct verifiers at threshold two")
    expect(rotation).toContain("this bounded ceremony only upgrades the initial one-of-one production roster")
  })

  it("commits the post-head recorded ruleset policy, not the mutable head artifact", () => {
    expect(witness).toContain("protocolV2RulesetSelection(state).rulesetHash")
    expect(witness).not.toContain("return head.cause.rulesetHash")
    expect(witness).toContain("rulesetAuthorization: verdict.rulesetAuthorization")
  })

  it("installs a keyless observer first and avoids pointless replay of an unchanged head", () => {
    expect(enable).toContain("observe")
    expect(enable).not.toContain("verifier-password")
    expect(enable).not.toContain("relayer-password")
    expect(observer).toContain("--if-changed")
    expect(observer).toContain("record head has not changed")
    expect(observer).toContain('.releaseId == $release')
    expect(observer).toContain('--release-id "$SYSTEMA_RELEASE_ID"')
    expect(lifecycle).toContain("releaseId:$release")
    const immutableArtifact = witness.slice(witness.indexOf("const artifact ="), witness.indexOf("const summary ="))
    const mutableSummary = witness.slice(
      witness.indexOf("const summary ="),
      witness.indexOf("mkdirSync(options.outputDir", witness.indexOf("const summary =")),
    )
    expect(immutableArtifact).not.toContain("releaseId")
    expect(mutableSummary).toContain("releaseId: options.releaseId")
    expect(witness.slice(witness.indexOf("function publishProgress"), witness.indexOf("const checkpointAbi")))
      .toContain("releaseId: options.releaseId")
    expect(service).toContain("forge-v3-lifecycle-prod.sh")
    expect(timer).toContain("OnUnitInactiveSec=2min")
    expect(witnessTimer).toContain("OnUnitInactiveSec=15min")
  })

  it("runs observation, receipt admission, checkpoint signing, and relay as separate identities", () => {
    expect(service).toContain("User=systema-witness")
    expect(service).toContain("SYSTEMA_PROD_LIFECYCLE_ROLE=observe")
    expect(bridgeService).toContain("User=systema-forge-bridge")
    expect(bridgeService).toContain("LoadCredential=lifecycle-token:")
    expect(bridgeService).not.toContain("verifier-password")
    expect(attestService).toContain("User=systema-forge-verifier")
    expect(attestService).toContain("LoadCredential=verifier-keystore:")
    expect(attestService).not.toContain("relayer-keystore")
    expect(relayService).toContain("User=systema-forge-relayer")
    expect(relayService).toContain("LoadCredential=relayer-keystore:")
    expect(relayService).not.toContain("verifier-keystore")
    for (const unit of [service, bridgeService, attestService, relayService]) {
      expect(unit).toContain("/usr/local/libexec/systema-release-exec")
      expect(unit).not.toContain("/srv/")
    }
  })

  it("refuses broad reused service identities and replaceable service roots", () => {
    expect(enable).toContain("service-identity.sh")
    for (const account of ["systema-witness", "systema-forge-bridge", "systema-forge-verifier", "systema-forge-relayer"]) {
      expect(enable).toContain(`systema_assert_existing_service_account_shape ${account}`)
      expect(enable).toContain(`systema_ensure_service_account ${account}`)
    }
    expect(enable).toContain("systema_require_service_path_topology")
    expect(enable).toContain('sudo install -d -o root -g systema-forge-publishers -m 3775 "$OUTPUT"')
  })
})

describe("Forge V3 lifecycle inspector exit codes", () => {
  const tsx = join(root, "node_modules", ".bin", "tsx")
  function inspect(deployment: object, rpc: string) {
    const dir = mkdtempSync(join(tmpdir(), "systema-inspect-test-"))
    try {
      writeFileSync(join(dir, "deployment-v3.json"), JSON.stringify(deployment))
      return spawnSync(tsx, ["tools/forge-v3-lifecycle-inspect.ts", "--environment", "prod",
        "--output-dir", dir, "--rpc", rpc], { cwd: root, encoding: "utf8" })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  const prod = {
    environment: "prod", chainId: 480, blockNumber: "1",
    contracts: { checkpoint: `0x${"1".repeat(40)}`, ingot: `0x${"2".repeat(40)}`, molt: `0x${"3".repeat(40)}` },
  }

  it("exits 75 only when the RPC cannot be reached", () => {
    const unreachable = inspect(prod, "https://127.0.0.1:1")
    expect(unreachable.stderr).toContain("Forge V3 lifecycle inspection refused")
    expect(unreachable.status).toBe(75)
  }, 60_000)

  it("keeps exit 1 for every other refusal", () => {
    const wrongRealm = inspect({ ...prod, environment: "staging" }, "https://127.0.0.1:1")
    expect(wrongRealm.stderr).toContain("does not name the prod Forge realm")
    expect(wrongRealm.status).toBe(1)
  }, 60_000)
})
