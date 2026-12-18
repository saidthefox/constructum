/**
 * Amendment 16 Part E.3: "a ruleset carrying this part is built only after a scan of the record
 * confirms that no standing name changes its collisions." This is that scan.
 *
 *   tsx tools/amendment16-name-scan.ts <dir holding events.jsonl and genesis-state.json>
 *
 * It compares the old blind comparison (`norm`) with the amended one (`normV16`) on every name the
 * record holds: the genesis name index, every filed ENTRY name and LABEL word, and every REPLACE
 * successor's name. `normV16` is strictly finer than `norm` (it only keeps marks `norm` drops), so if
 * the two agree on every recorded name, no recorded collision can change and no recorded name moves
 * in the name index. It also reports which recorded names the amended shape rule would refuse.
 * Exit 0 = safe to build; exit 1 = a name changes (listed).
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { nameShapeError, nameShapeErrorV16, norm, normV16 } from "../src/core/canonical"

const dir = process.argv[2]
if (!dir) { console.error("usage: tsx tools/amendment16-name-scan.ts <record dir>"); process.exit(2) }

const genesis = JSON.parse(readFileSync(join(dir, "genesis-state.json"), "utf8")) as { names: Record<string, unknown> }
const names: { where: string; name: string }[] = []
for (const line of readFileSync(join(dir, "events.jsonl"), "utf8").split("\n")) {
  if (!line) continue
  const e = JSON.parse(line) as { seq: number; kind: string; payload: Record<string, unknown> }
  const p = e.payload
  if (e.kind === "ACT_FILED" && p.actKind === "ENTRY" && typeof p.name === "string") names.push({ where: `seq ${e.seq} ENTRY`, name: p.name })
  if (e.kind === "ACT_FILED" && p.actKind === "LABEL" && typeof p.text === "string") names.push({ where: `seq ${e.seq} LABEL`, name: p.text })
  const spec = p.replacementSpec as Record<string, unknown> | undefined
  if (e.kind === "CONTEST_FILED" && spec && typeof spec.canonicalName === "string") names.push({ where: `seq ${e.seq} REPLACE`, name: spec.canonicalName })
}

// A genesis index key is already a `norm` output; `normV16` of it equals it exactly when it carries
// no letter outside Latin, Greek and Cyrillic that a dropped mark could have followed. Any non-ASCII
// key is listed for a human to read.
const genesisKeys = Object.keys(genesis.names)
const genesisNonAscii = genesisKeys.filter(k => /[^\x00-\x7f]/.test(k))

const changed = names.filter(n => norm(n.name) !== normV16(n.name))
const nonAscii = names.filter(n => /[^\x00-\x7f]/.test(n.name))
const newlyRefused = names.filter(n => !nameShapeError(n.name.trim()) && nameShapeErrorV16(n.name.trim()))

console.log(`genesis name index: ${genesisKeys.length} keys, ${genesisNonAscii.length} non-ASCII`)
for (const k of genesisNonAscii) console.log(`  genesis key ${JSON.stringify(k)}`)
console.log(`recorded names: ${names.length} (${nonAscii.length} non-ASCII)`)
for (const n of nonAscii) console.log(`  non-ASCII ${n.where}: ${JSON.stringify(n.name)} norm=${JSON.stringify(norm(n.name))} normV16=${JSON.stringify(normV16(n.name))}`)
console.log(`names whose comparison changes: ${changed.length}`)
for (const n of changed) console.log(`  CHANGES ${n.where}: ${JSON.stringify(n.name)}`)
console.log(`names the old shape accepted and the amended shape refuses: ${newlyRefused.length}`)
for (const n of newlyRefused) console.log(`  REFUSED ${n.where}: ${JSON.stringify(n.name)} — ${nameShapeErrorV16(n.name.trim())}`)
const ok = !changed.length && !genesisNonAscii.length
console.log(ok ? "SAFE: no recorded name changes its comparison" : "NOT SAFE: read the list above")
process.exit(ok ? 0 : 1)
