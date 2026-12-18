/**
 * What a contest is called on a surface. A STRIKE or a REPLACE names its defect; a correction (Amendment 17 Part O
 * item 2) names no defect — the part it corrects is its allegation — and its projected `challengeType` is only the
 * column's placeholder, never shown as a defect it does not allege.
 */
export function contestHeadline(c: { mode: string; challengeType: string; part?: string | null }): string {
  if (c.mode === "CORRECT") return c.part ? `CORRECTION of ${c.part}` : "CORRECTION"
  return c.challengeType
}
