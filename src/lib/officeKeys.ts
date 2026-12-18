import type { CoreState } from "../core/types"

/** Is this fingerprint one of the kingdom's office keys (court, governance, sequencer) in this fold? */
export function isOfficeKey(state: Pick<CoreState, "keys">, fingerprint: string): boolean {
  const { court, governance, sequencer } = state.keys
  return fingerprint === court || fingerprint === governance || fingerprint === sequencer
}
