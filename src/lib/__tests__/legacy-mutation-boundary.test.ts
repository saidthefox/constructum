import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const root = process.cwd()
const lib = (name: string) => join(root, "src/lib", name)
const read = (file: string) => readFileSync(file, "utf8")

function routeFiles(directory = join(root, "src/app/api")): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return routeFiles(path)
    return entry.name === "route.ts" ? [path] : []
  })
}

const mutation = "(?:create|createMany|update|updateMany|delete|deleteMany|upsert)"
const constitutionalModel = [
  "entry", "definition", "facet", "entryFacet", "edge", "challenge", "label",
  "galleryVote", "nudge", "coherenceFlag", "judgeVote", "judgeVoteRevision",
  "vote", "contribution", "round", "roll", "prediction", "aspect",
  "untanglingResult", "stake", "holdback", "raid", "ingot",
].join("|")
const directConstitutionalWrite = new RegExp(
  `\\bprisma\\.(?:${constitutionalModel})\\.${mutation}\\s*\\(`,
)

describe("single constitutional mutation topology", () => {
  it("keeps every application route off direct constitutional projection writes", () => {
    for (const file of routeFiles()) {
      expect(read(file), file).not.toMatch(directConstitutionalWrite)
    }
  })

  it("physically removes the duplicate imperative rule engines", () => {
    for (const name of ["coherence.ts", "ladder.ts", "reputation.ts", "ruling.ts"]) {
      expect(existsSync(lib(name)), name).toBe(false)
    }
  })

  it("keeps retained gameplay helpers read-only", () => {
    for (const name of [
      "contest.ts", "judge.ts", "labels.ts", "nudge.ts", "replace.ts",
      "escrow.ts", "raid.ts", "lineage.ts",
    ]) {
      const source = read(lib(name))
      expect(source, name).not.toMatch(
        new RegExp(`\\bprisma\\.[A-Za-z0-9_]+\\.${mutation}\\s*\\(`),
      )
      expect(source, name).not.toMatch(/\b(?:submitCommand|protocolSubmit|shadowSubmit)\s*\(/)
    }
  })

  it("allows only local identity rows in the retained key helpers", () => {
    const chain = read(lib("chain.ts"))
    const chainWrites = [...chain.matchAll(
      new RegExp(`\\bprisma\\.([A-Za-z0-9_]+)\\.(${mutation})\\s*\\(`, "g"),
    )].map(match => `${match[1]}.${match[2]}`)
    expect(chainWrites).toEqual(["chainKey.create"])

    const wallet = read(lib("wallet.ts"))
    const walletWrites = [...wallet.matchAll(
      new RegExp(`\\bprisma\\.([A-Za-z0-9_]+)\\.(${mutation})\\s*\\(`, "g"),
    )].map(match => `${match[1]}.${match[2]}`)
    expect(walletWrites).toEqual(["agentWallet.create"])
  })

  it("has no archived-chain POST implementation in routes or retained/report helpers", () => {
    const files = [
      ...routeFiles(),
      ...[
        "chain.ts", "contest.ts", "judge.ts", "labels.ts", "nudge.ts", "replace.ts",
        "escrow.ts", "raid.ts", "lineage.ts", "wallet.ts", "reconcile.ts", "backfill.ts", "sweep.ts",
      ].map(lib),
    ]
    for (const file of files) {
      const source = read(file)
      if (!/CHAIN_URL|systema-chain/.test(source)) continue
      expect(source, file).not.toMatch(/method\s*:\s*["']POST["']/)
      expect(source, file).not.toMatch(
        /fetch\s*\(\s*`\$\{CHAIN_URL\}\/(?:spend|settle|release|royalty|supersede)\b/,
      )
    }
  })
})
