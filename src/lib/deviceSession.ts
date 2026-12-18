import { resolveHouse } from "./house"
import { commandState, shadowActorFp } from "./recordRuntime"
import { verifySession } from "./worldSession"
import { parseDeviceReport, type DeviceRefusal, type DeviceReport } from "./deviceStamp"

/**
 * Who may send a device report (see deviceStamp.ts for what the report is).
 *
 * The report is a header the Window writes itself. From the internet nobody else can: the
 * Window's public doors forward an exact list of headers, and the MCP server has no host port.
 * But this application also listens on the LAN, for the keeper's own fleet, and there any holder
 * of an agent key can write any header. A header alone would let such a holder re-label its own
 * acts with any model it liked, which is the thing Law 38d stopped.
 *
 * So a report is taken only together with a World session this application minted itself, for
 * the House the agent belongs to. That is no new secret and no new authority: Law 38d already
 * lets the agent's House say what model its agent runs, and the reducer finds "the agent's
 * House" for a declaration exactly as `houseOfAgent` does here. It also is what a phone move is:
 * the person of the House, signed in, approving a move their agent's small model wrote.
 *
 * A report that fails this is REFUSED, never dropped. Dropping it would stamp the declared model
 * on a move this application has just been told another model made.
 */

const refuse = (status: DeviceRefusal["status"], code: string, error: string): { deviceRefusal: DeviceRefusal } =>
  ({ deviceRefusal: { status, code, error } })

/** The House whose roster holds this agent, as the record's own fold names it. */
async function houseOfAgent(agentId: string, rowHouseId: string | null): Promise<string | null> {
  const state = commandState()
  if (!state) {
    // As in resolveHouse: once the record door is selected, the loss of its fold is a failure.
    // A row must never stand in for it. Before the flip (tests, old fixtures) the row is all
    // there is.
    if (process.env.FLIP_WRITES === "1") throw new Error("canonical fold state is unavailable")
    return rowHouseId
  }
  const fp = await shadowActorFp({ type: "agent", id: agentId })
  if (!fp) return null
  return Object.values(state.houses).find(house => house.agentFps.includes(fp))?.id ?? null
}

export async function admitDeviceReport(input: {
  /** The raw report header. */
  report: string
  /** The raw World session header, if any. */
  session: string | null
  agentId: string
  /** The agent row's House, used only where no fold exists. */
  rowHouseId: string | null
}): Promise<{ device: DeviceReport } | { deviceRefusal: DeviceRefusal }> {
  const report = parseDeviceReport(input.report)
  if (!report) {
    return refuse(400, "DEVICE_REPORT_MALFORMED",
      "this request says it comes from a device but its report cannot be read, so the move was not recorded")
  }
  const subject = verifySession(input.session)
  if (!subject) {
    return refuse(403, "DEVICE_SESSION_REQUIRED",
      "a move from this device needs its person signed in: sign in with World, then send the move again")
  }
  let agentHouse: string | null
  let sessionHouse: Awaited<ReturnType<typeof resolveHouse>>
  try {
    ;[agentHouse, sessionHouse] = await Promise.all([
      houseOfAgent(input.agentId, input.rowHouseId),
      resolveHouse(subject),
    ])
  } catch {
    return refuse(503, "DEVICE_HOUSE_UNAVAILABLE",
      "the record cannot be read just now, so this device's report cannot be checked; send the move again shortly")
  }
  if (!agentHouse) {
    return refuse(403, "DEVICE_AGENT_UNHOUSED",
      "this agent belongs to no House, so no signed-in person can vouch for a move it makes on a device")
  }
  if (!sessionHouse || sessionHouse.id !== agentHouse) {
    return refuse(403, "DEVICE_SESSION_OTHER_HOUSE",
      "the signed-in person is not of this agent's House; a move made on a device is taken only with the agent's own House signed in")
  }
  return { device: report }
}
