/** Shape validation for the replacement command payload. Execution belongs to the reducer. */

const EDGE_TYPES = [
  "CONTAINS", "INSTANCE_OF", "DERIVED_FROM", "DEPENDS_ON", "SERVES",
  "EXPLICIT_FORM_OF", "SUPERSEDES", "SAME_CONSTRUCT_AS", "NAME_COLLISION_WITH",
]

type Spec = Record<string, unknown>
const text = (value: unknown) => typeof value === "string" ? value.trim() : ""

export function validateReplacementSpec(targetType: string, spec: unknown): string | null {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    return "mode REPLACE requires a replacementSpec object describing the successor"
  }
  const replacement = spec as Spec
  if (targetType === "ENTRY") {
    if (text(replacement.existingEntryId)) return null
    if (!text(replacement.canonicalName) || !text(replacement.scopeJustification) || !text(replacement.definitionBody)) {
      return "ENTRY replacementSpec needs either existingEntryId (a confirmed entry that takes the place) or a full draft: canonicalName, scopeJustification, definitionBody — a replacement must carve (Law 5)"
    }
    return null
  }
  if (targetType === "DEFINITION") {
    return text(replacement.body) ? null : "DEFINITION replacementSpec needs body (the corrected definition text)"
  }
  if (targetType === "EDGE") {
    if (!text(replacement.fromEntryId) || !text(replacement.toEntryId)) {
      return "EDGE replacementSpec needs fromEntryId and toEntryId"
    }
    if (!EDGE_TYPES.includes(text(replacement.edgeType))) {
      return `EDGE replacementSpec edgeType must be one of: ${EDGE_TYPES.join(", ")}`
    }
    if (text(replacement.fromEntryId) === text(replacement.toEntryId)) {
      return "EDGE replacementSpec cannot be a self-loop"
    }
    return null
  }
  if (targetType === "FACET") {
    return "facets are deleted from the rulebook — nothing replaces a display lens"
  }
  return `unsupported targetType ${targetType}`
}
