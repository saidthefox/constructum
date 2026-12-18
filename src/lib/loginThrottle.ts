/**
 * Failed-password throttle for /api/auth/login (2026-10-06).
 *
 * The password door is not forwarded by the public Window, but the app port is open to the LAN
 * (Opus 5.5 analysis, S-4), and an ADMIN password is the court. It had no limit at all: any LAN
 * host could guess at an operator's password as fast as scrypt answered.
 *
 * Two in-memory windows, both counting FAILURES only (a success clears its account's count):
 *  - per account: PER_ACCOUNT failures within WINDOW_MS refuse further tries for that email until
 *    the window passes. Keyed by the email the caller names, so it holds however the caller varies
 *    its source address. It can also be used to keep an operator out for one window; that is the
 *    price of a door that cannot be guessed through.
 *  - overall: OVERALL failures within WINDOW_MS refuse every password login until the oldest
 *    falls out, which bounds a spray across many emails and this map's memory.
 *
 * In-memory is deliberate: the app is one process, and a restart forgetting the counts is no worse
 * than the door before this existed.
 */
export const WINDOW_MS = 15 * 60_000
export const PER_ACCOUNT = 5
export const OVERALL = 100

const accounts = new Map<string, number[]>()
let overall: number[] = []

const key = (email: unknown) => (typeof email === "string" ? email.trim().toLowerCase() : "")
const recent = (times: number[], now: number) => times.filter(t => now - t < WINDOW_MS)

/** Seconds until this email may try again, or 0 when it may try now. */
export function loginRetryAfter(email: unknown, now = Date.now()): number {
  overall = recent(overall, now)
  const mine = recent(accounts.get(key(email)) ?? [], now)
  let until = 0
  if (mine.length >= PER_ACCOUNT) until = Math.max(until, mine[0] + WINDOW_MS)
  if (overall.length >= OVERALL) until = Math.max(until, overall[0] + WINDOW_MS)
  return until ? Math.max(1, Math.ceil((until - now) / 1000)) : 0
}

export function recordLoginFailure(email: unknown, now = Date.now()): void {
  overall = recent(overall, now)
  overall.push(now)
  const k = key(email)
  accounts.set(k, [...recent(accounts.get(k) ?? [], now), now])
  if (accounts.size > OVERALL * 2) {
    for (const [name, times] of accounts) if (!recent(times, now).length) accounts.delete(name)
  }
}

export function recordLoginSuccess(email: unknown): void {
  accounts.delete(key(email))
}

/** Test seam: forget every count. */
export function resetLoginThrottle(): void {
  accounts.clear()
  overall = []
}
