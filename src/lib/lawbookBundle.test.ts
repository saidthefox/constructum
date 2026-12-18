import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { decodeLawbook, verifyLawbookBundle } from "./lawbookBundle"

const digest = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex")
const bytes = (value: string) => Buffer.from(value, "utf8")

function fixture(selected = "LAWS.md", content = "The law.\n") {
  const rows = [
    `${digest("Staging law.\n")}  LAWS-staging.md`,
    `${digest(content)}  ${selected}`,
    `${digest("The stance.\n")}  SYSTEMA-CONSTRUCTUM-ORIENTATION.md`,
  ].join("\n") + "\n"
  return { law: bytes(content), manifest: bytes(rows) }
}

describe("lawbook distribution provenance", () => {
  it("returns identities derived only from exact law and manifest bytes", () => {
    const { law, manifest } = fixture()
    expect(verifyLawbookBundle("/laws/LAWS.md", law, manifest)).toEqual({
      file: "LAWS.md",
      contentSha256: digest(law),
      filesManifestSha256: digest(manifest),
    })
  })

  it("rejects drift, absence, malformed manifests, unsafe names, and duplicate paths", () => {
    const { law, manifest } = fixture()
    expect(() => verifyLawbookBundle("/laws/LAWS.md", bytes("changed\n"), manifest)).toThrow("do not match")
    expect(() => verifyLawbookBundle("/laws/missing.md", law, manifest)).toThrow("absent")
    expect(() => verifyLawbookBundle("/laws/LAWS.md", law, bytes("not a manifest\n"))).toThrow("malformed")
    expect(() => verifyLawbookBundle("/laws/LAWS.md", law,
      bytes(`${digest(law)}  ../LAWS.md\n`))).toThrow("unsafe")
    expect(() => verifyLawbookBundle("/laws/LAWS.md", law,
      bytes(`${digest(law)}  LAWS.md\n${digest(law)}  LAWS.md\n`))).toThrow("unique")
  })

  it("requires canonical newline-terminated UTF-8 inputs", () => {
    const { law, manifest } = fixture()
    expect(() => verifyLawbookBundle("/laws/LAWS.md", law, manifest.subarray(0, -1))).toThrow("canonical")
    expect(() => decodeLawbook(Uint8Array.from([0xc3, 0x28]))).toThrow()
  })
})
