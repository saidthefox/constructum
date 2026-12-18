/**
 * Load, validate and index the sealed judgment repair evidence once, while the process is still
 * booting.
 *
 * Public history needs it for any act with pre-genesis judgments, and the first reader after a
 * start paid for it: reading, validating and indexing the ~50 MB file on the single request thread.
 * The first /api/act read after release 47 took 2.0 s, later ones ~0.02 s (2026-10-14). The loader
 * and its lookups live on globalThis, so loading here serves every route bundle.
 *
 * It is an accelerator, never a proof: a failure here is logged and boot continues, because every
 * read still loads the evidence through the same loader with the same validation, and the release
 * Compose profile has already refused to start Next without valid evidence. Set
 * `SYSTEMA_WARM_JUDGMENT_EVIDENCE=0` to skip it.
 */
export interface JudgmentEvidenceWarmResult {
  warmed: boolean
  ms: number
  reason?: string
}

export async function warmJudgmentEvidence(): Promise<JudgmentEvidenceWarmResult> {
  const started = Date.now()
  if (process.env.SYSTEMA_WARM_JUDGMENT_EVIDENCE === "0") {
    return { warmed: false, ms: 0, reason: "disabled by SYSTEMA_WARM_JUDGMENT_EVIDENCE=0" }
  }
  try {
    const { configuredVoteRevisionEvidence } = await import("./judgmentEvidence")
    // Exactly the loader the public reads call. A runtime configured without evidence serves only
    // event-derived history, so it has nothing to warm.
    const evidence = configuredVoteRevisionEvidence()
    if (!evidence) return { warmed: false, ms: Date.now() - started, reason: "no judgment repair evidence configured" }
    const { indexSealedJudgmentEvidence } = await import("./publicJudgments")
    if (!indexSealedJudgmentEvidence(evidence)) {
      return { warmed: false, ms: Date.now() - started, reason: "the loader returned evidence it did not seal" }
    }
    return { warmed: true, ms: Date.now() - started }
  } catch (error) {
    return {
      warmed: false,
      ms: Date.now() - started,
      reason: error instanceof Error ? error.message : String(error),
    }
  }
}
