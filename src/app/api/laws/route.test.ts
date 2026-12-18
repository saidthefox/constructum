import { createHash } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const policy = vi.hoisted(() => ({
  expected: "8f57a402c554f5997f3ddff083241a0858dfc22f522312e37ec4e802792dca58",
}))

vi.mock("@/lib/lawbookLicense", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/lawbookLicense")>()
  return {
    ...actual,
    assertReviewedLawbookLicense: (provenance: { licenseSha256?: string }) => {
      if (provenance.licenseSha256 !== policy.expected) throw new Error("unreviewed test license")
    },
  }
})

const md = "# The Laws of Test\n\n*Judgments retained.*\n\n## Record\n\n**Law 1 — Keep it** The body.\n"
const license = "Test lawbook license\n"
const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex")
const manifest = `${sha256(md)}  LAWS.md\n${sha256(license)}  LICENSE\n`
let root = ""

async function serve(law = md, files = manifest, licenseText = license) {
  await writeFile(join(root, "LAWS.md"), law)
  await writeFile(join(root, "FILES.sha256"), files)
  await writeFile(join(root, "LICENSE"), licenseText)
}

async function get(path = "/api/laws") {
  const { GET } = await import("./route")
  return GET(new NextRequest(`http://systema.test${path}`))
}

describe("GET /api/laws", () => {
  beforeEach(async () => {
    policy.expected = sha256(license)
    root = await mkdtemp(join(tmpdir(), "systema-laws-test-"))
    process.env.LAWS_PATH = join(root, "LAWS.md")
    vi.resetModules()
  })

  afterEach(async () => {
    delete process.env.LAWS_PATH
    await rm(root, { recursive: true, force: true })
  })

  it("serves deterministic content-addressed provenance without inventing amendment time", async () => {
    await serve()
    const response = await get()
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({
      name: "The Laws of Test",
      amendedAt: null,
      count: 1,
      provenance: {
        file: "LAWS.md",
        contentSha256: sha256(md),
        filesManifestSha256: sha256(manifest),
        licenseFile: "LICENSE",
        licenseSha256: sha256(license),
      },
      license: {
        spdx: "CC-BY-SA-4.0",
        url: "https://creativecommons.org/licenses/by-sa/4.0/",
        file: "/api/laws?format=license",
        sha256: "418f0e71954f4fd1a3428c72f53847f3532a4d3f125eb160fbf7afbbb80f1d7d",
      },
    })
    expect(body.amendmentTimeStatus).toContain("filesystem timestamps are not constitutional evidence")
    expect(response.headers.get("link")).toContain('rel="license"')
  })

  it("serves the same manifest-bound bytes as markdown", async () => {
    await serve()
    const response = await get("/api/laws?format=md")
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8")
    expect(response.headers.get("link")).toContain("creativecommons.org/licenses/by-sa/4.0/")
    expect(await response.text()).toBe(md)
  })

  it("serves the same manifest-bound license bytes", async () => {
    await serve()
    const response = await get("/api/laws?format=license")
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8")
    expect(response.headers.get("link")).toContain("creativecommons.org/licenses/by-sa/4.0/")
    expect(await response.text()).toBe(license)
  })

  it("fails closed when the licensed lawbook bundle omits or drifts its license", async () => {
    await serve(md, `${sha256(md)}  LAWS.md\n`)
    expect((await get()).status).toBe(503)

    await serve(md, manifest, `${license}changed\n`)
    expect((await get()).status).toBe(503)
  })

  it("fails closed when a different license is internally manifest-consistent", async () => {
    await serve()
    policy.expected = "418f0e71954f4fd1a3428c72f53847f3532a4d3f125eb160fbf7afbbb80f1d7d"
    expect((await get()).status).toBe(503)
  })

  it("fails closed without disclosing its internal path when bytes drift", async () => {
    await serve(`${md}changed\n`)
    const response = await get()
    expect(response.status).toBe(503)
    const body = await response.json()
    expect(body.error).toContain("does not match")
    expect(JSON.stringify(body)).not.toContain("/laws/")
  })
})
