/**
 * Production readiness includes replaying the canonical record. Next calls register once in
 * each server process; getWriter's global registry makes every route bundle in that process use
 * the same proven writer and the same hourly clock.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return
  // Log every event-loop freeze of a second or more, with the requests in flight, from the first
  // moment, boot's own replays included (2026-10-01). It only observes, so it can never block boot.
  try {
    const { startEventLoopWatch } = await import("./lib/eventLoopWatch")
    startEventLoopWatch()
  } catch (error) {
    console.warn("event-loop watch could not start", error)
  }
  // Keep the terminating Node API behind the same compile-time runtime branch as every other
  // Node-only readiness dependency. Otherwise Next also analyzes it for its Edge bundle.
  const { terminateFailedBoot } = await import("./lib/bootFailure")
  try {
    const { assertReleaseRuntimeConfiguration } = await import("./lib/runtimeConfig")
    assertReleaseRuntimeConfiguration()
    const { liveDials } = await import("./record/liveDials")
    liveDials()
    const { assertFlipWriterReady } = await import("./lib/recordRuntime")
    await assertFlipWriterReady()
    // Pay for the judgment replay here rather than in the first public read of an act: it takes
    // minutes on a grown record and the single request thread serves nothing meanwhile. Never a
    // boot proof — the read path rebuilds it correctly if this is skipped or fails.
    const { warmCanonicalJudgmentReplay } = await import("./lib/warmJudgmentReplay")
    const warm = await warmCanonicalJudgmentReplay()
    console.log(warm.warmed
      ? `canonical judgment projection warmed through seq ${warm.headSeq} in ${warm.ms} ms`
      : `canonical judgment projection not warmed (${warm.reason}); the first public read will build it`)
    // The sealed judgment repair evidence likewise: two seconds of loading and validation on the
    // first read of an act otherwise (2026-10-14). The release Compose gate still validates it in
    // its own process before Next starts; this loads it into the serving one. Never a boot proof.
    const { warmJudgmentEvidence } = await import("./lib/warmJudgmentEvidence")
    const evidence = await warmJudgmentEvidence()
    console.log(evidence.warmed
      ? `judgment repair evidence loaded and indexed in ${evidence.ms} ms`
      : `judgment repair evidence not warmed (${evidence.reason}); the first public read will load it`)
    // The graph-history dial is a second complete replay. It yields the event loop as it folds, so
    // it is built after readiness rather than before it: the app answers throughout, and the first
    // reader of the record page no longer waits minutes for cuts nobody had built yet.
    void import("./app/api/graph/history/route")
      .then(async ({ warmGraphHistoryIndex }) => {
        const cuts = await warmGraphHistoryIndex()
        console.log(cuts.warmed
          ? `graph history cuts ${cuts.seeded ? "seeded from their checkpoint" : "rebuilt"} through seq ${cuts.headSeq} in ${cuts.ms} ms`
          : `graph history cuts not warmed (${cuts.reason}); the first record-page read will build them`)
        // Both fold-riding projections now stand at the head: persist them so the next boot starts
        // from here instead of from the last periodic checkpoint.
        const { persistDerivedCheckpointsAtHead } = await import("./lib/recordRuntime")
        persistDerivedCheckpointsAtHead()
      })
      .catch(error => console.warn("graph history warm-up could not start", error))
  } catch (error) {
    terminateFailedBoot(error)
  }
}
