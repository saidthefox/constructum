import { createHash } from "node:crypto"
import { posix } from "node:path"

const MANIFEST_ENTRY = /^([0-9a-f]{64})  ([^\r\n]+)$/

export type LawbookProvenance = {
  file: string
  contentSha256: string
  filesManifestSha256: string
  licenseFile?: string
  licenseSha256?: string
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

/**
 * Bind the served bytes to the immutable lawbook distribution's closed file
 * manifest. Amendment time is deliberately not inferred here: a filesystem
 * timestamp is deployment metadata, not constitutional evidence.
 */
export function verifyLawbookBundle(
  lawPath: string,
  lawBytes: Uint8Array,
  manifestBytes: Uint8Array,
  licenseBytes?: Uint8Array,
): LawbookProvenance {
  const file = posix.basename(lawPath)
  if (!file || file === "." || file === ".." || file === "FILES.sha256") {
    throw new Error("the selected lawbook filename is invalid")
  }

  const manifestText = new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes)
  if (!manifestText.endsWith("\n")) throw new Error("the lawbook file manifest is not canonical")

  const entries = manifestText.slice(0, -1).split("\n")
  if (entries.length === 0 || entries.some(line => line.length === 0)) {
    throw new Error("the lawbook file manifest is empty or malformed")
  }

  let previous: Buffer | undefined
  let expected: string | undefined
  let expectedLicense: string | undefined
  const seen = new Set<string>()
  for (const line of entries) {
    const match = MANIFEST_ENTRY.exec(line)
    if (!match) throw new Error("the lawbook file manifest contains a malformed entry")
    const [, digest, path] = match
    if (path.startsWith("/") || path === "." || path === ".." || path.startsWith("./") ||
        path.startsWith("../") || path.endsWith("/..") || path.includes("/../") ||
        path.includes("\\") || path === "FILES.sha256") {
      throw new Error("the lawbook file manifest contains an unsafe path")
    }
    const pathBytes = Buffer.from(path, "utf8")
    if (seen.has(path) || (previous && Buffer.compare(previous, pathBytes) >= 0)) {
      throw new Error("the lawbook file manifest paths are not unique and sorted")
    }
    seen.add(path)
    previous = pathBytes
    if (path === file) expected = digest
    if (path === "LICENSE") expectedLicense = digest
  }

  if (!expected) throw new Error("the selected lawbook is absent from the file manifest")
  const contentSha256 = sha256(lawBytes)
  if (contentSha256 !== expected) throw new Error("the served lawbook bytes do not match the file manifest")

  let licenseSha256: string | undefined
  if (licenseBytes) {
    if (!expectedLicense) throw new Error("the lawbook license is absent from the file manifest")
    licenseSha256 = sha256(licenseBytes)
    if (licenseSha256 !== expectedLicense) {
      throw new Error("the lawbook license bytes do not match the file manifest")
    }
  }

  return {
    file,
    contentSha256,
    filesManifestSha256: sha256(manifestBytes),
    ...(licenseSha256 ? { licenseFile: "LICENSE", licenseSha256 } : {}),
  }
}

export function decodeLawbook(lawBytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(lawBytes)
}
