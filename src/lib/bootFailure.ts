/**
 * Next may report a rejected instrumentation hook while leaving its listener alive. No release
 * process may serve after configuration, dial, record, lease, or projection proof failed, so
 * terminate at the outermost Node boot boundary rather than trusting the framework.
 */
export function terminateFailedBoot(error: unknown): never {
  console.error("systema: boot readiness failed — exiting", error)
  process.exit(1)
}
