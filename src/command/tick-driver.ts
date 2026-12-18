export type TickResult = { accepted: boolean; reason?: string }
export type TickTimer = ReturnType<typeof setInterval>

type TickDriverOptions = {
  now?: () => number
  schedule?: (callback: () => void, delayMs: number) => TickTimer
  report?: (message: string, error?: unknown) => void
}

/**
 * Install the constitutional clock exactly once for a live writer runtime.
 *
 * Writer recovery and clock ownership are deliberately separate: protocol-v2 checkpoint
 * recovery no longer constructs the retired v1 writer, so the clock cannot be a side effect of
 * v1 construction. The actor is resolved at firing time so a lawful key rotation is picked up
 * without restarting the process.
 */
export function ensureHourlyTick(
  existing: TickTimer | null,
  actor: () => string | undefined,
  submit: (actor: string, id: string) => Promise<TickResult>,
  options: TickDriverOptions = {},
): TickTimer {
  if (existing) return existing

  const now = options.now ?? Date.now
  const schedule = options.schedule ?? setInterval
  const report = options.report ?? ((message: string, error?: unknown) => {
    if (error === undefined) console.error(message)
    else console.error(message, error)
  })
  const timer = schedule(() => {
    const sequencer = actor()
    if (!sequencer) return report("shadow: TICK failed — command state unavailable")
    const hour = Math.floor(now() / 3_600_000)
    submit(sequencer, `system.tick:${hour}`)
      .then(result => {
        if (!result.accepted) report(`shadow: TICK rejected — ${result.reason}`)
      })
      .catch(error => report("shadow: TICK failed —", error))
  }, 3_600_000)
  timer.unref?.()
  return timer
}
