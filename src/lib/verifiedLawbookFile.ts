import { readFile } from "node:fs/promises"
import { posix } from "node:path"
import { decodeLawbook, verifyLawbookBundle, type LawbookProvenance } from "@/lib/lawbookBundle"
import { assertReviewedLawbookLicense } from "@/lib/lawbookLicense"

export type VerifiedLawbookFile = {
  bytes: ArrayBuffer
  text: string
  licenseBytes: ArrayBuffer
  provenance: LawbookProvenance
}

function exactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

/**
 * Read one public lawbook file through the distribution's closed manifest boundary.
 *
 * The selected file and the reviewed license must both be members of the sibling
 * FILES.sha256 manifest and must match its exact bytes. Decoding happens only after
 * those checks and is fatal on invalid UTF-8. Callers deliberately receive only
 * manifest-derived basenames and digests, never deployment-internal paths.
 */
export async function readVerifiedLawbookFile(filePath: string): Promise<VerifiedLawbookFile> {
  const directory = posix.dirname(filePath)
  const [bytes, manifestBytes, licenseBytes] = await Promise.all([
    readFile(/* turbopackIgnore: true */ filePath),
    readFile(/* turbopackIgnore: true */ posix.join(directory, "FILES.sha256")),
    readFile(/* turbopackIgnore: true */ posix.join(directory, "LICENSE")),
  ])

  const provenance = verifyLawbookBundle(filePath, bytes, manifestBytes, licenseBytes)
  assertReviewedLawbookLicense(provenance)
  // The reviewed license is public text as well as a digest-bound authorization boundary.
  // Keep its UTF-8 check here so every consumer gets exactly the same fail-closed contract.
  new TextDecoder("utf-8", { fatal: true }).decode(licenseBytes)

  return {
    bytes: exactArrayBuffer(bytes),
    text: decodeLawbook(bytes),
    licenseBytes: exactArrayBuffer(licenseBytes),
    provenance,
  }
}
