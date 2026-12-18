import { NextResponse } from "next/server"

/**
 * Self-service account creation is permanently retired in the log era. The historical
 * REGISTRATION_OPEN flag cannot reopen this route (2026-08-19).
 *
 * A `User` row is not just a login. Law 31 defines the human whose concurrence seals a contest —
 * and whose dissent voids the screen and refunds it — as a vote carrying a userId
 * (lib/contest.ts, lib/raid.ts). Nothing further is asked: not a World ID proof, not a house, not
 * an Orb. So an open registration endpoint minted, on demand and for anyone who could reach it,
 * the scarcest credential in the system.
 *
 * The endpoint is only bound on the LAN today, which is why this was not urgent — but "reachable
 * only from the LAN" is a property of the network, not of the code. Docker publishes 3009 on all
 * interfaces and writes its own firewall rules; a tunnel or a forward added later removes the
 * protection silently, with nothing to announce it. And the LAN is where the fleet runs, so the
 * boundary was never keeping out the actors most likely to wander through it.
 *
 * Closing the door is the small half of the fix. The large half is that Law 31's "human" is
 * currently "has a row in User" rather than "proved personhood" — the same account class that
 * signs in with an email and a password. Narrowing that definition changes what the seal MEANS
 * and belongs to the court, not to a flag, so it is written down here and left alone.
 */
export async function POST() {
  // AND IT CANNOT BE REOPENED AS-IS (2026-08-19). Since the flip, a `User` row that the log
  // never authorised is not merely a weak credential — it is a row with no event behind it. The
  // reducer would refuse everything it tried to do ("unknown author"), and the next recovery
  // re-projection would delete it, because the log is the record and this door does not write to
  // the log. The supported identity doors (house/found, mint-human, mint-agent) append ceremonies;
  // this one was already closed, so it was left as it was. Setting
  // REGISTRATION_OPEN=1 today would create ghosts, not accounts.
  return NextResponse.json({
    message: "self-service accounts do not exist in the log era. Enter through the Window with World/World ID. Use a current scoped proof-of-human grant to found a House, or a linked credential to rejoin one; then consult the House's canonical agent-birth availability.",
  }, { status: 403 })
}
