import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const ROOT = join(__dirname, "..", "..")
const read = (...parts: string[]) => readFileSync(join(ROOT, ...parts), "utf8")

function applicationSources(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const stat = statSync(path)
    if (stat.isDirectory()) out.push(...applicationSources(path))
    else if (/\.tsx?$/.test(name) && !name.endsWith(".test.ts") && !name.endsWith(".test.tsx")) out.push(path)
  }
  return out
}

describe("private HouseAlias boundary", () => {
  it("does not let an application route grant access from raw-alias row presence", () => {
    const offenders = applicationSources(join(ROOT, "src", "app"))
      .filter(path => /prisma\.houseAlias\.(?:find|count)/.test(readFileSync(path, "utf8")))
      .map(path => path.slice(ROOT.length + 1))
    expect(offenders).toEqual([])
  })

  it("keeps raw aliases out of public archive, retired genesis, and diagnostics surfaces", () => {
    const archive = read("tools", "export-archive.ts")
    expect(archive).toMatch(/house_alias:\s*"retained raw credential subject/)
    expect(archive).not.toMatch(/^[ \t]*house_alias:\s*\{\s*cols:/m)
    expect(archive).not.toContain("hit[0]")
    expect(archive).toContain('findings.push(`${rel}: ${r.name}`)')

    const proxy = read("src", "proxy.ts")
    expect(proxy).toContain('"/api/admin/shadow-genesis"')
    expect(proxy).not.toContain("prisma.")

    const diagnostics = read("src", "record", "diagnostics-capability.ts")
    expect(diagnostics).toContain('["house_credential", "credentialKey,houseId,sourceCommitment,status,createdAt,revokedAt"')
    expect(diagnostics).not.toMatch(/(?:public\.)?house_alias/)
  })
})
