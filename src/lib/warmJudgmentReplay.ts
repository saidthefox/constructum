/**
 * Build the canonical judgment projection once, while the process is still booting.
 *
 * The projection is derived by replaying the whole record under its retained rulesets, and the app
 * has one request thread, so the first `/api/act` or `/api/history` after a start used to pay for
 * it while serving nothing else: 80 s at seq 12,736 and 137 s at 12,813, growing with the record
 * (production, 2026-09-18/19). Doing it here moves that cost into the deploy window, where the
 * operator is already waiting, instead of onto whoever opens the app first.
 *
 * It is an accelerator, never a proof: a failure here is logged and boot continues, because the
 * same replay still runs — correctly, and with the same verification — on first read. Set
 * `SYSTEMA_WARM_JUDGMENT_REPLAY=0` to skip it, for instance to get a slow host serving sooner.
 */
export interface JudgmentWarmResult {
  warmed: boolean
  ms: number
  headSeq?: number
  reason?: string
}

export async function warmCanonicalJudgmentReplay(): Promise<JudgmentWarmResult> {
  const started = Date.now()
  if (process.env.SYSTEMA_WARM_JUDGMENT_REPLAY === "0") {
    return { warmed: false, ms: 0, reason: "disabled by SYSTEMA_WARM_JUDGMENT_REPLAY=0" }
  }
  try {
    const { commandEvents, commandGenesisState } = await import("./recordRuntime")
    const events = commandEvents()
    const snapshot = commandGenesisState()
    // Exactly the inputs the public reads use. A tier without the command door, or a record whose
    // genesis carries no state sidecar, has nothing to warm and no read that would want it.
    if (!events?.length || !snapshot) {
      return { warmed: false, ms: Date.now() - started, reason: "no canonical writer to warm" }
    }
    const { replayCanonicalJudgments } = await import("../projector/judgment-projection")
    await replayCanonicalJudgments(events, snapshot)
    return { warmed: true, ms: Date.now() - started, headSeq: events.at(-1)?.seq }
  } catch (error) {
    return {
      warmed: false,
      ms: Date.now() - started,
      reason: error instanceof Error ? error.message : String(error),
    }
  }
}
