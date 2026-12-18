import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { describe, expect, it } from "vitest"

/**
 * Current documents describe the present; history describes the past and says so.
 *
 * Every dated "at the 2026-09-14 review cut" paragraph once meant a host state that no longer
 * existed, and a reader had no way to tell. Two rules keep that from recurring: a document outside
 * docs/history/ may not narrate a review cut as if it were live, and a document inside it opens with
 * the banner that names it historical. Every relative Markdown link must also resolve, so a moved
 * document cannot leave a dangling reference behind.
 */
const root = resolve(__dirname, "..", "..")
const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "third_party"])

function markdownFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || name.startsWith("._")) continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) markdownFiles(path, out)
    else if (name.endsWith(".md")) out.push(path)
  }
  return out
}

const all = markdownFiles(root)
const history = all.filter(path => relative(root, path).startsWith("docs/history/"))
const current = all.filter(path => !relative(root, path).startsWith("docs/history/"))
const STALE = /At (?:the|that) (?:2026-09-14 )?(?:read-only )?(?:review|reviewed|release) cut|read-only review, 2026-09-14|At that cut|this dated comparison|review snapshot/

describe("current documents", () => {
  it("do not narrate a past review cut as if it were live", () => {
    const offenders = current
      .map(path => [relative(root, path), readFileSync(path, "utf8").match(STALE)?.[0]] as const)
      .filter(([, hit]) => hit)
    expect(offenders).toEqual([])
  })

  it("resolve every relative Markdown link", () => {
    const broken: string[] = []
    for (const path of all) {
      const text = readFileSync(path, "utf8")
      for (const match of text.matchAll(/\]\(([^)\s#]+\.md)(?:#[^)]*)?\)/g)) {
        const target = match[1]
        if (/^[a-z]+:/.test(target)) continue
        if (!existsSync(resolve(dirname(path), target))) broken.push(`${relative(root, path)} -> ${target}`)
      }
    }
    expect(broken).toEqual([])
  })
})

describe("historical documents", () => {
  it("open with the banner that names them historical", () => {
    const unmarked = history
      .filter(path => relative(root, path) !== "docs/history/README.md")
      .filter(path => !readFileSync(path, "utf8").startsWith("> **Historical document.**"))
      .map(path => relative(root, path))
    expect(unmarked).toEqual([])
    expect(history.length).toBeGreaterThan(1)
  })
})
