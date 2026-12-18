// Law 12-ii deploy step (2026-08-14): recompute every label's textNorm under the revised
// normalizer (NFKD, fold case + diacritics, keep every script's letters and digits).
// Run INSIDE the app container after the new image is up:
//   docker exec systema-app node scripts/recompute-textnorm.mjs          (report only)
//   docker exec systema-app node scripts/recompute-textnorm.mjs --write  (apply)
// Reports any NEW norm collisions the revision creates (e.g. café vs cafe) — those are
// pre-existing near-duplicates the old normalizer could not see; they are contest targets,
// never blockers. Idempotent: rows already carrying the new norm are skipped.
import { PrismaClient } from "@prisma/client"

const prisma = new PrismaClient()
const norm = (s) =>
  s.normalize("NFKD").toLowerCase().replace(/\p{M}+/gu, "").replace(/[^\p{L}\p{N}]+/gu, "")

const write = process.argv.includes("--write")
const labels = await prisma.label.findMany({ select: { id: true, text: true, textNorm: true, entryId: true, lang: true, status: true } })
let changed = 0
const byNew = new Map()
for (const l of labels) {
  const n = norm(l.text)
  byNew.set(n, (byNew.get(n) ?? []).concat({ ...l, newNorm: n }))
  if (n === l.textNorm) continue
  changed++
  if (write) await prisma.label.update({ where: { id: l.id }, data: { textNorm: n } })
}
const collisions = [...byNew.entries()].filter(([n, rows]) =>
  n && new Set(rows.filter(r => r.status !== "REJECTED").map(r => r.entryId)).size > 1)
console.log(JSON.stringify({
  mode: write ? "written" : "report-only",
  labels: labels.length,
  changed,
  emptyNorms: labels.filter(l => !norm(l.text)).map(l => ({ id: l.id, text: l.text })),
  newCollisions: collisions.map(([n, rows]) => ({
    norm: n,
    holders: rows.map(r => ({ entryId: r.entryId, text: r.text, lang: r.lang, status: r.status })),
  })).slice(0, 50),
  newCollisionsTotal: collisions.length,
}, null, 2))
await prisma.$disconnect()
