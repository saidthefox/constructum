import { describe, expect, it } from "vitest"
import { assertReviewedLawbookLicense, LAWBOOK_LICENSE } from "@/lib/lawbookLicense"

const provenance = (licenseSha256?: string) => ({
  file: "LAWS.md",
  contentSha256: "a".repeat(64),
  filesManifestSha256: "b".repeat(64),
  licenseFile: "LICENSE",
  licenseSha256,
})

describe("reviewed lawbook license policy", () => {
  it("accepts only the exact selected license identity", () => {
    expect(() => assertReviewedLawbookLicense(provenance(LAWBOOK_LICENSE.sha256))).not.toThrow()
    expect(() => assertReviewedLawbookLicense(provenance("c".repeat(64)))).toThrow(/not the reviewed/)
    expect(() => assertReviewedLawbookLicense(provenance())).toThrow(/not the reviewed/)
  })
})
