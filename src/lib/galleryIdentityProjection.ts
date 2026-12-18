import { createHash } from "node:crypto"

const DOMAIN = "systema.gallery.identity-projection.v1\0"

/**
 * A Gallery event's identity tag is part of the canonical record and remains the projector's
 * natural key. Diagnostics need equality, not that tag itself, so their dedicated column carries
 * a domain-separated digest. Hashing here also makes retained v1 tags safe even when they predate
 * the protocol-v2 lowercase-sha256 shape requirement.
 */
export function galleryIdentityProjection(recordIdentity: string): string {
  return createHash("sha256").update(DOMAIN).update(recordIdentity).digest("hex")
}
