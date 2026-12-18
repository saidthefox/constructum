/** Historical-report constants only. Raid transitions are implemented by the protocol reducer. */
export const RAID_COALITION_TTL_MS = parseInt(
  process.env.RAID_COALITION_TTL_MS || String(7 * 24 * 60 * 60 * 1000),
)

export const RAID_TERMINAL: readonly string[] = ["STRUCK", "UPHELD", "DISMISSED", "EXPIRED", "VOID"] // VOID: Amendment 17 Part P rider 1
