/**
 * Names are validated and normalized by the protocol implementation itself. These re-exports
 * keep HTTP adapters on that one implementation; all former PostgreSQL label writers are gone.
 */
export { nameShapeError, norm as normalizeLabel } from "../core/canonical"
/** The name rule in force for a folded state (Law 12-ii; Amendment 16 Part E). Prefer these: a name
 *  filed under the amendment is compared, and stored in the name index, by its rule. */
export { nameNorm, nameShape } from "../core/names"
