import { canonical } from "@/core/canonical"
import type { SelfCheckObserver } from "@/lib/graphHistoryIndex"
import { commandEvents, commandGenesisState } from "@/lib/recordRuntime"
import {
  CanonicalJudgmentProjection,
  cachedCanonicalJudgmentProjection,
  seedCanonicalJudgmentReplay,
} from "@/projector/judgment-projection"

/**
 * The judgment projection's half of the daily self-check. The projection the process rides on the
 * writer's fold is captured at the replay's starting head; a fresh projection observes the same
 * replay; the two are compared at that head. Disagreement is reported and the fresh fold installed
 * (when the head has not moved); agreement is reported too, so the log shows the check ran.
 */
export function createJudgmentSelfCheck(): SelfCheckObserver | null {
  const events = commandEvents()
  const snapshot = commandGenesisState()
  if (!events?.length || !snapshot) return null
  const startHead = events.at(-1)!
  const ridden = cachedCanonicalJudgmentProjection(events, snapshot)
  const fresh = new CanonicalJudgmentProjection(snapshot)
  return {
    observe: (event, outcome) => { fresh.observe(event, outcome) },
    finish: async headSeq => {
      if (headSeq !== startHead.seq) {
        return { ok: true, detail: `judgment self-check: replay head ${headSeq} differs from its start ${startHead.seq}; comparison skipped` }
      }
      if (!ridden) return { ok: true, detail: `judgment self-check: no ridden projection at seq ${startHead.seq} to compare` }
      const ok = canonical(fresh.toWire()) === canonical(ridden.toWire())
      if (!ok) {
        const now = commandEvents()
        if (now?.at(-1)?.hash === startHead.hash) seedCanonicalJudgmentReplay(now, snapshot, fresh, startHead)
      }
      return {
        ok,
        detail: ok
          ? `judgment self-check: ${fresh.all().length} positions agree with a fresh fold through seq ${headSeq}`
          : `judgment self-check: ridden positions DISAGREE with a fresh fold through seq ${headSeq}; the fresh fold was installed`,
      }
    },
  }
}
