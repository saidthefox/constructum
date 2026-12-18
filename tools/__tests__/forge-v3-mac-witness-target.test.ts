import { afterEach, describe, expect, it } from "vitest"
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { spawnSync } from "node:child_process"
import { join } from "node:path"

// Runs the real Mac witness script (Linux stands in for macOS; Node at /usr/local/bin/node is one
// the launcher accepts) with a fake rsync, curl, witness and signer. The record has moved past the
// primary's candidate: the Mac must replay through that candidate's position and sign it, instead
// of replaying to its own head and never meeting the primary.
const root = join(__dirname, "..", "..")
const NODE = "/usr/local/bin/node"
const runnable = spawnSync("jq", ["--version"]).status === 0 && spawnSync("curl", ["--version"]).status === 0 &&
  existsSync(NODE) && !existsSync("/usr/bin/rsync") // the fake rsync must win (ssh is only checked for)
const BUNDLE = "b".repeat(64)
const RELEASE = "c".repeat(64)
const hash = (seq: number) => String(seq % 10).repeat(64)

const cleanup: string[] = []
afterEach(() => { while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true }) })

function setup(primary: object) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "systema-mac-witness-")))
  cleanup.push(dir)
  const state = join(dir, "state"), code = join(state, "releases", BUNDLE, "code"), source = join(dir, "source"), bin = join(dir, "bin")
  for (const path of [join(code, "node_modules", "tsx", "dist"), join(code, "records"), join(code, "rulesets"), source, bin, join(dir, ".local", "bin")]) {
    mkdirSync(path, { recursive: true })
  }
  copyFileSync(join(root, "tools", "ops", "mac", "forge-v3-witness-prod"), join(dir, "forge-v3-witness-prod"))
  writeFileSync(join(code, ".release-id"), `${RELEASE}\n`)
  writeFileSync(join(code, "records", "systema-bedrock-provenance-v1.json"), "{}")
  writeFileSync(join(source, "events.jsonl"), [1, 2, 3, 4, 5].map(seq => JSON.stringify({ seq, hash: hash(seq) })).join("\n") + "\n")
  writeFileSync(join(source, "genesis-state.json"), "{}")
  writeFileSync(join(source, "deployment-v3.json"), JSON.stringify({
    schema: "systema.forge-v3-deployment-readback.v1", environment: "prod", chainId: "480",
    contracts: { checkpoint: `0x${"1".repeat(40)}`, ingot: `0x${"2".repeat(40)}` },
  }))
  writeFileSync(join(dir, "primary.json"), JSON.stringify(primary))
  const exe = (path: string, body: string) => { writeFileSync(path, `#!/usr/bin/env bash\n${body}`); chmodSync(path, 0o755) }
  // rsync copies each named remote file into the destination. (The script puts the system paths
  // first, so the real curl reads the primary summary from a file:// URL.)
  exe(join(bin, "rsync"), `args=(); for a in "$@"; do case "$a" in -*) ;; *) args+=("$a") ;; esac; done
dest=\${args[-1]}; unset 'args[-1]'
for src in "\${args[@]}"; do f=\${src##*/}; if [ "\${dest: -1}" = / ]; then cp "${source}/$f" "$dest$f"; else cp "${source}/$f" "$dest"; fi; done
`)
  exe(join(bin, "ssh"), "exit 0\n")
  exe(join(dir, ".local", "bin", "systema-prod-witness-sign"), `printf '%s\\n' "$1" >>"${join(dir, "signed")}"\n`)
  // The witness: records its arguments, and summarizes the record through --through-seq (or whole).
  writeFileSync(join(code, "node_modules", "tsx", "dist", "cli.mjs"), `
import { readFileSync, writeFileSync, appendFileSync } from "node:fs"
const args = process.argv.slice(3)
const opt = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1] }
appendFileSync(${JSON.stringify(join(dir, "replays"))}, args.join(" ") + "\\n")
const events = readFileSync(opt("--record-dir") + "/events.jsonl", "utf8").trim().split("\\n").map(line => JSON.parse(line))
const through = opt("--through-seq")
const head = through ? events.find(event => event.seq === Number(through)) : events.at(-1)
if (!head) { process.stderr.write("no such position\\n"); process.exit(1) }
const commitments = n => ({ stateDigest: "0x" + "d".repeat(63) + n, claimRoot: "0x" + "e".repeat(63) + n, checkpointDigest: "0x" + "f".repeat(63) + n })
writeFileSync(opt("--output-dir") + "/latest.json", JSON.stringify({
  schema: "systema.mechanical-witness.v1", environment: "prod", releaseId: opt("--release-id"), phase: "candidate",
  recordHeadSeq: head.seq, recordHeadHash: "0x" + head.hash, ...commitments(head.seq),
  verification: { constitutionalRecord: true, stateReplay: true, coinLotAssay: true, deploymentBindings: true },
}))
`)
  const run = () => spawnSync("bash", [join(dir, "forge-v3-witness-prod")], {
    encoding: "utf8",
    env: {
      PATH: `${bin}:/usr/bin:/bin`, HOME: dir, SYSTEMA_MAC_WITNESS_ROOT: state, SYSTEMA_CODE_ROOT: code,
      SYSTEMA_MAC_BUNDLE_ID: BUNDLE, SYSTEMA_NODE: NODE, SYSTEMA_MAC_WITNESS_MODE: "full",
      SYSTEMA_SOURCE_HOST: "witness@record-host", SYSTEMA_PRIMARY_WITNESS_URL: `file://${join(dir, "primary.json")}`,
    } as unknown as NodeJS.ProcessEnv,
  })
  return { dir, state, run, read: (name: string) => existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8").trim() : "" }
}

const candidateAt = (seq: number) => ({
  schema: "systema.mechanical-witness.v1", environment: "prod", releaseId: RELEASE, phase: "candidate",
  recordHeadSeq: seq, recordHeadHash: `0x${hash(seq)}`,
  stateDigest: `0x${"d".repeat(63)}${seq}`, claimRoot: `0x${"e".repeat(63)}${seq}`, checkpointDigest: `0x${"f".repeat(63)}${seq}`,
})

describe.skipIf(!runnable)("Mac witness on a moving record (behaviour)", () => {
  it("replays through the primary candidate's position and signs it, though the record has moved on", () => {
    const h = setup(candidateAt(3))
    const result = h.run()
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(h.read("replays")).toContain("--through-seq 3")
    expect(h.read("signed")).toBe("3")
    expect(JSON.parse(readFileSync(join(h.state, "status.json"), "utf8"))).toMatchObject({ phase: "healthy", comparison: "agrees" })
  })

  it("replays its own head when the primary has no candidate, and signs nothing", () => {
    const h = setup({ ...candidateAt(3), phase: "waiting_for_claim" })
    expect(h.run().status).toBe(0)
    expect(h.read("replays")).toContain("--through-seq 5")
    expect(h.read("signed")).toBe("")
  })

  it("still refuses a candidate whose commitments disagree at the same position", () => {
    const h = setup({ ...candidateAt(3), claimRoot: `0x${"0".repeat(64)}` })
    expect(h.run().status).toBe(2)
    expect(h.read("signed")).toBe("")
    expect(JSON.parse(readFileSync(join(h.state, "status.json"), "utf8"))).toMatchObject({ comparison: "mismatch" })
  })
})
