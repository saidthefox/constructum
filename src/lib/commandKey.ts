/**
 * A fresh caller idempotency key for one command submitted from a browser form.
 *
 * Since protocol v2, every command door refuses a request without an `Idempotency-Key`
 * ("protocol v2 requires a caller-supplied idempotency key"), and the forms in this app sent none:
 * the court's Resolve Challenge, Rule Raid and Promote buttons, the Lineage console and the
 * /contribute page all failed (found 2026-10-07, when the court had to rule a parked contest from
 * the browser console). One key per submission; the key is the command id, 1-128 characters of
 * [A-Za-z0-9._:-]. Built from crypto.getRandomValues because crypto.randomUUID exists only in
 * secure contexts, and the LAN admin portal is plain HTTP.
 */
export function newCommandKey(label: string): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  const safe = label.replace(/[^A-Za-z0-9._:-]/g, "-").slice(0, 40) || "ui"
  return `ui.${safe}.${Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("")}`
}
