import { describe, expect, it } from "vitest"
import { existsSync, readFileSync, statSync } from "node:fs"
import { createHash } from "node:crypto"
import { dirname, join, relative } from "node:path"

const root = join(__dirname, "..", "..")
const ops = join(root, "tools", "ops")
const runner = readFileSync(join(ops, "mac", "forge-v3-witness-prod"), "utf8")
const plist = readFileSync(join(ops, "mac", "website.quartermachines.systema-prod-witness.plist"), "utf8")
const installer = readFileSync(join(ops, "install-mac-prod-witness.sh"), "utf8")
const signer = readFileSync(join(ops, "mac", "forge-v3-sign-prod"), "utf8")
const provisioner = readFileSync(join(ops, "mac", "forge-v3-provision-prod-verifier"), "utf8")
const enableFull = readFileSync(join(ops, "forge-v3-enable-mac-prod-full.sh"), "utf8")
const launcher = readFileSync(join(ops, "mac", "systema-prod-witness-launcher"), "utf8")
const receiver = readFileSync(join(ops, "forge-v3-accept-cosignature.sh"), "utf8")
const installReceiver = readFileSync(join(ops, "install-forge-cosigner-upload.sh"), "utf8")
const enablePrimary = readFileSync(join(ops, "forge-v3-enable-prod-witness.sh"), "utf8")
const witnessPackage = JSON.parse(readFileSync(join(ops, "mac", "witness-runtime", "package.json"), "utf8"))
const witnessLock = JSON.parse(readFileSync(join(ops, "mac", "witness-runtime", "package-lock.json"), "utf8"))
const license = readFileSync(join(root, "LICENSE"), "utf8")

describe("Mac production mechanical witness", () => {
  it("starts at login and repeats at the production witness cadence", () => {
    expect(plist).toContain("<key>RunAtLoad</key>")
    expect(plist).toContain("<key>StartInterval</key>")
    expect(plist).toContain("<integer>900</integer>")
    expect(plist).toContain("website.quartermachines.systema-prod-witness")
  })

  it("defaults to keyless replay and constrains full mode to a same-head signature", () => {
    expect(runner).toContain("tools/forge-v3-witness.ts")
    expect(runner).toContain("--environment prod")
    expect(runner).toContain('--release-id "$RELEASE_ID"')
    expect(runner).toContain("releaseId:$release")
    expect(runner).toContain("bundleId:$bundle")
    expect(runner).toContain("systema.mac-mechanical-witness.v1")
    expect(runner).toContain("MODE=${MODE:-observe}")
    expect(runner).toContain('[ "$comparison" = "agrees" ]')
    expect(runner).toContain('[ "$primary_phase" = "candidate" ]')
    expect(runner).toContain("systema-prod-witness-sign")
    expect(runner).toContain("checkpointPublication:false")
    expect(runner).toContain("receiptAdmission:false")
    expect(runner).toContain("proofRelay:false")
    expect(plist).not.toMatch(/verifier|relayer|bearer|keystore|password/i)
    expect(installer).toContain("witness-runtime/package-lock.json")
    expect(installer).toContain('cp "$ROOT/LICENSE" "$payload/code/LICENSE"')
    expect(installer).toContain('cp "$ROOT/.release-id" "$payload/code/.release-id"')
    expect(installer).toContain('"$npm_path" ci --omit=dev --ignore-scripts')
    expect(installer).not.toContain("/Volumes/workspaces/systema-constructum")
    expect(installer).toContain("forge-v3-attest.ts")
    expect(installer).toContain("systema-prod-witness-provision-verifier")
  })

  it("carries the repository's exact MIT grant in the standalone witness payload", () => {
    expect(witnessPackage).toMatchObject({ private: true, license: "MIT" })
    expect(witnessLock.packages[""]).toMatchObject({
      name: "systema-production-witness-runtime",
      license: "MIT",
    })
    expect(createHash("sha256").update(license).digest("hex"))
      .toBe("9252247221026434396bea78806a1fcd06ce66df2845028c393fec0caa1395da")
  })

  it("keeps the Mac key local and publishes only a candidate-bound signature receipt", () => {
    expect(provisioner).toContain("openssl rand -hex 32")
    expect(provisioner).toContain("aes-256-cbc -pbkdf2 -iter 200000")
    expect(signer).toContain("--signature-only")
    expect(signer).toContain("systema-forge-cosignature-upload")
    expect(signer).not.toMatch(/relay|forge-v3-relay|forge-v3-melt/i)
    expect(enableFull).toContain("verifierThreshold == 2")
    expect(enableFull).toContain(".comparison == \"agrees\"")
  })

  it("distinguishes different heads from an actual same-head mismatch", () => {
    expect(runner).toContain("comparison=primary_in_progress")
    expect(runner).toContain("comparison=different_head")
    expect(runner).toContain("comparison=mismatch")
    expect(runner).toContain('jq -n -e --slurpfile local')
    expect(runner).toContain("releaseId == $primary[0].releaseId")
    expect(runner).toContain("recordHeadHash == $primary[0].recordHeadHash")
    expect(runner).toContain("stateDigest == $primary[0].stateDigest")
    expect(runner).toContain("claimRoot == $primary[0].claimRoot")
    expect(runner).toContain("checkpointDigest == $primary[0].checkpointDigest")
  })

  it("compares only against a finished primary run: a failed one is nothing to compare, not a mismatch", () => {
    // 2026-10-07: during an internet outage the primary's last run failed after recording its head; the
    // Mac recovered first, compared with that failure document and raised a false same-head mismatch.
    const unfinished = runner.indexOf("comparison=primary_unfinished")
    expect(unfinished).toBeGreaterThan(-1)
    expect(unfinished).toBeLessThan(runner.indexOf("comparison=mismatch"))
    expect(runner).toContain("^(candidate|waiting_for_deployment|waiting_for_claim|waiting_for_record_advance)$")
    const guard = runner.slice(runner.indexOf("comparison=primary_in_progress"), unfinished)
    expect(guard).toContain("! [[ \"$primary_phase\" =~")
  })

  it("calls only disagreeing commitments a mismatch, and a release difference a stalled quorum", () => {
    const mismatch = runner.slice(runner.indexOf("elif ! jq -n -e"), runner.indexOf("comparison=mismatch"))
    expect(mismatch).toContain("recordHeadHash == $primary[0].recordHeadHash")
    expect(mismatch).toContain("stateDigest == $primary[0].stateDigest")
    expect(mismatch).not.toContain("releaseId")
    const skew = runner.slice(runner.indexOf("comparison=mismatch"), runner.indexOf("comparison=release_differs"))
    expect(skew).toContain("$local[0].releaseId == $primary[0].releaseId")
    expect(skew).toContain("comparison=agrees")
    expect(runner).toContain("phase=release_skew")
    // Signing still needs a healthy phase and an exact agreement, release included.
    expect(runner).toContain('[ "$MODE" = "full" ] && [ "$phase" = "healthy" ] && [ "$comparison" = "agrees" ]')
  })

  it("can run under its own account as a system daemon without a Mac password per release", () => {
    expect(installer).toContain("SYSTEMA_MAC_WITNESS_LAUNCH:-agent")
    expect(installer).toContain('[ "${MAC_HOST%%@*}" = systema-witness ] || fail "daemon mode runs only as the dedicated systema-witness account"')
    expect(installer).toContain("<key>UserName</key>")
    // Daemon activation installs the bundle and moves the selector; it never bootstraps a GUI LaunchAgent.
    const daemonBranch = installer.slice(installer.indexOf('if [ "$launch_mode" = agent ]; then\n  launchctl bootout'))
    expect(daemonBranch).toContain('elif cmp -s "$state/$label.daemon.plist" "/Library/LaunchDaemons/$label.plist"; then')
    expect(daemonBranch).toContain("daemon=needs-root-install")
    expect(installer).toContain('install -m 0444 "$work/$label.plist" "$state/.$label.daemon.plist.$token"')
    expect(installer).toContain("sudo launchctl bootstrap system /Library/LaunchDaemons/%s.plist")
  })

  it("keeps live topology out of source and renders it only while installing", () => {
    expect(runner).toContain("<operator>@<record-host>")
    expect(installer).toContain("<operator>@<mac-mini>")
    expect(installer).toContain("<operator>@<record-host>")
    expect(plist).toContain("SYSTEMA_SOURCE_HOST")
    expect(plist).toContain("SYSTEMA_SIGNATURE_UPLOAD_HOST")
    expect(plist).not.toContain("SYSTEMA_CODE_ROOT")
    expect(installer).toContain("launchctl bootstrap")
    expect(installer).toContain("launchctl kickstart")
  })

  it("separates candidate preparation from reviewed content-addressed activation", () => {
    expect(installer).toContain('case "$ACTION" in')
    expect(installer).toContain("prepare)")
    expect(installer).toContain("activate)")
    expect(installer).toContain("CONFIRM_MAC_PROD_WITNESS_ACTIVATION")
    expect(installer).toContain("select-reviewed-content-addressed-bundle")
    expect(installer).toContain('releases="$state/releases"')
    expect(installer).toContain("FILES.sha256")
    expect(installer).toContain('mv -- "$incoming" "$final"')
    expect(installer).toContain("SYSTEMA_MAC_VERIFY_BUNDLE_ID")
    expect(installer).not.toContain("rsync -az --delete")
    expect(installer).not.toContain(".local/share/systema-prod-witness")
  })

  it("verifies a complete immutable bundle and its host interpreter before each exec", () => {
    expect(launcher).toContain('shasum -a 256 "$manifest"')
    expect(launcher).toContain("FILES.sha256 is not an exhaustive unique inventory")
    expect(launcher).toContain("manifest paths are not byte-sorted")
    expect(launcher).toContain("contains a symbolic link")
    expect(launcher).toContain("contains a multiply linked file")
    expect(launcher).toContain("bundle remains writable")
    expect(launcher).toContain("HOST-NODE.path")
    expect(launcher).toContain("HOST-NODE.sha256")
    expect(launcher).toContain('export SYSTEMA_CODE_ROOT="$BUNDLE/code"')
    expect(launcher).toContain('export SYSTEMA_MAC_BUNDLE_ID="$BUNDLE_ID"')
    expect(launcher).toContain('export SYSTEMA_NODE="$NODE_PATH"')
    for (const executable of [runner, signer, provisioner]) {
      expect(executable).toContain("node_modules/tsx/dist/cli.mjs")
      expect(executable).not.toContain("node_modules/.bin/tsx")
    }
  })

  it("admits signatures only through a locked fixed-command upload principal", () => {
    expect(signer).toContain('"systema-forge-cosignature-upload $candidate_seq $address"')
    expect(signer).not.toContain("scp ")
    expect(signer).not.toContain(" sh -s")
    expect(receiver).toContain("SSH_ORIGINAL_COMMAND")
    expect(receiver).toContain('address" = "$expected_signer')
    expect(receiver).toContain("head -c 65537")
    expect(receiver).toContain("systema.mechanical-witness-signature.v1")
    expect(receiver).toContain('(keys | sort) == ([')
    expect(receiver).toContain("systema-forge-cosignatures:3770")
    expect(installReceiver).toContain("UPLOAD_USER=systema-forge-cosigner-upload")
    expect(installReceiver).toContain('restrict,command="%s %s"')
    expect(installReceiver).toContain("EXPECTED_SIGNER")
    expect(installReceiver).toContain("systema_assert_group_members_exact")
    expect(installReceiver).not.toContain("SUDO_USER")
    expect(enablePrimary).not.toContain("SUDO_USER")
    expect(enableFull).toContain("systema-forge-cosignature-upload-probe")
    expect(enableFull).toContain("expected forced-command receiver")
  })
  it("ships every source file the witness entry points import", () => {
    // The payload is a hand-kept list; a list that falls behind the import graph produces a bundle
    // that installs, verifies its own manifest, and then cannot start. Walk the real graph instead.
    const block = installer.match(/rsync -aR \\\n([\s\S]*?)"\$payload\/code\/"/)
    expect(block).not.toBeNull()
    const shipped = [...block![1].matchAll(/\.\/(\S+) \\/g)].map((m) => m[1])
    const covered = (file: string) => shipped.some((entry) => file === entry || file.startsWith(`${entry}/`))
    const resolve = (from: string, specifier: string) => {
      const base = join(dirname(join(root, from)), specifier)
      for (const candidate of [base, `${base}.ts`, `${base}.mjs`, `${base}.js`, join(base, "index.ts")]) {
        if (existsSync(candidate) && statSync(candidate).isFile()) return relative(root, candidate)
      }
      throw new Error(`unresolved import ${specifier} from ${from}`)
    }
    const seen = new Set<string>()
    const queue = ["tools/forge-v3-witness.ts", "tools/forge-v3-attest.ts"]
    while (queue.length > 0) {
      const file = queue.pop()!
      if (seen.has(file)) continue
      seen.add(file)
      const source = readFileSync(join(root, file), "utf8")
      for (const m of source.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["'](\.{1,2}\/[^"']+)["']/g)) {
        queue.push(resolve(file, m[1]))
      }
    }
    const missing = [...seen].filter((file) => !covered(file)).sort()
    expect(missing).toEqual([])
    expect(seen.size).toBeGreaterThan(10)
  })
})
