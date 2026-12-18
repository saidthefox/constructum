import { createHash } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const policy = vi.hoisted(() => ({ expected: "" }))

vi.mock("@/lib/lawbookLicense", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/lawbookLicense")>()
  return {
    ...actual,
    assertReviewedLawbookLicense: (provenance: { licenseSha256?: string }) => {
      if (provenance.licenseSha256 !== policy.expected) throw new Error("unreviewed test license")
    },
  }
})

const stance = Buffer.from("# The Stance of Test\r\n\r\n## Arrival\r\n\r\nExact café bytes.\r\n", "utf8")
const license = Buffer.from("Test lawbook license\n", "utf8")
const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex")
const manifestFor = (content: Uint8Array = stance, licenseBytes: Uint8Array = license) =>
  `${sha256(licenseBytes)}  LICENSE\n${sha256(content)}  SYSTEMA-CONSTRUCTUM-ORIENTATION.md\n`
let root = ""

async function serve(
  content: Uint8Array = stance,
  files: string | Uint8Array = manifestFor(content),
  licenseBytes: Uint8Array = license,
) {
  await writeFile(join(root, "SYSTEMA-CONSTRUCTUM-ORIENTATION.md"), content)
  await writeFile(join(root, "FILES.sha256"), files)
  await writeFile(join(root, "LICENSE"), licenseBytes)
}

async function get(path = "/api/stance") {
  const { GET } = await import("./route")
  return GET(new NextRequest(`http://systema.test${path}`))
}

describe("GET /api/stance", () => {
  beforeEach(async () => {
    policy.expected = sha256(license)
    root = await mkdtemp(join(tmpdir(), "systema-stance-test-"))
    process.env.STANCE_PATH = join(root, "SYSTEMA-CONSTRUCTUM-ORIENTATION.md")
    vi.resetModules()
  })

  afterEach(async () => {
    delete process.env.STANCE_PATH
    await rm(root, { recursive: true, force: true })
  })

  it("serves manifest-bound doctrine with public distribution provenance", async () => {
    await serve()
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("link")).toContain("creativecommons.org/licenses/by-sa/4.0/")
    const body = await response.json()
    expect(body).toMatchObject({
      title: "The Stance of Test",
      sections: ["Arrival"],
      markdown: stance.toString("utf8"),
      source: "served SYSTEMA-CONSTRUCTUM-ORIENTATION.md from the deployment's closed lawbook distribution",
      license: { spdx: "CC-BY-SA-4.0" },
      provenance: {
        file: "SYSTEMA-CONSTRUCTUM-ORIENTATION.md",
        contentSha256: sha256(stance),
        filesManifestSha256: sha256(manifestFor()),
        licenseFile: "LICENSE",
        licenseSha256: sha256(license),
      },
    })
    expect(JSON.stringify(body)).not.toContain(root)
  })

  it("returns the selected file's exact UTF-8 bytes as markdown", async () => {
    await serve()
    const response = await get("/api/stance?format=md")
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8")
    expect(response.headers.get("link")).toContain("creativecommons.org/licenses/by-sa/4.0/")
    expect(Buffer.from(await response.arrayBuffer())).toEqual(stance)
  })

  it("fails closed on selected-file drift and does not disclose its internal path", async () => {
    await serve(Buffer.from(`${stance.toString("utf8")}changed\n`), manifestFor())
    const response = await get()
    expect(response.status).toBe(503)
    const body = await response.json()
    expect(body.error).toContain("does not match")
    expect(JSON.stringify(body)).not.toContain(root)
  })

  it("fails closed when the manifest is malformed or omits the selected file", async () => {
    await serve(stance, "not a manifest\n")
    expect((await get()).status).toBe(503)

    await serve(stance, `${sha256(license)}  LICENSE\n`)
    expect((await get()).status).toBe(503)
  })

  it("fails closed when manifest-consistent selected or manifest bytes are not UTF-8", async () => {
    const invalid = Uint8Array.from([0xc3, 0x28])
    await serve(invalid, manifestFor(invalid))
    expect((await get()).status).toBe(503)

    await serve(stance, Uint8Array.from([0xff, 0x0a]))
    expect((await get()).status).toBe(503)
  })

  it("fails closed when an accepted manifest-consistent license is not UTF-8", async () => {
    const invalid = Uint8Array.from([0xff, 0x0a])
    policy.expected = sha256(invalid)
    await serve(stance, manifestFor(stance, invalid), invalid)
    expect((await get()).status).toBe(503)
  })

  it("fails closed when a different license is internally manifest-consistent", async () => {
    const other = Buffer.from("A different license\n", "utf8")
    await serve(stance, manifestFor(stance, other), other)
    expect((await get()).status).toBe(503)
  })
})
