import type { LawbookProvenance } from "@/lib/lawbookBundle"

export const LAWBOOK_LICENSE = {
  spdx: "CC-BY-SA-4.0",
  name: "Creative Commons Attribution-ShareAlike 4.0 International",
  url: "https://creativecommons.org/licenses/by-sa/4.0/",
  attribution: "Systema Constructum lawbook — saidthefox",
  file: "/api/laws?format=license",
  scope: "covered lawbook expression; copyright permission does not confer canonical authority",
  sha256: "418f0e71954f4fd1a3428c72f53847f3532a4d3f125eb160fbf7afbbb80f1d7d",
} as const

/** Refuse to attach the selected license claim to a different, merely self-consistent bundle. */
export function assertReviewedLawbookLicense(provenance: LawbookProvenance): void {
  if (provenance.licenseFile !== "LICENSE" || provenance.licenseSha256 !== LAWBOOK_LICENSE.sha256) {
    throw new Error("the lawbook license is not the reviewed CC BY-SA release license")
  }
}
