#!/usr/bin/env node
/**
 * Set a user's password, in place.
 *
 * WHY THIS EXISTS: prisma/seed.ts also updates the admin password (`update: { hashedPassword }`),
 * but it is a SEED — the same run creates entries, definitions, facets, edges and contributions.
 * Pointing it at a live database to change one password would write a second copy of the founding
 * taxonomy into the record. This does only the one thing.
 *
 * The password is read from the terminal with echo off. Never pass it as an argument: argv lands
 * in shell history, in `ps` output for every user on the box, and in any wrapper's logs.
 *
 * Hashing is scrypt with a 16-byte hex salt and a 64-byte key, stored `salt:hex` — identical to
 * lib/password.ts, which is what verifies it. If that file's scheme ever changes, change this too.
 *
 * It must run from inside /app — @prisma/client resolves against the image's node_modules, so a
 * copy dropped in /tmp dies with ERR_MODULE_NOT_FOUND. After the next image build it ships in
 * place and the copy step is unnecessary.
 *
 *   docker cp scripts/set-user-password.mjs systema-app:/app/scripts/
 *   docker exec -it systema-app node /app/scripts/set-user-password.mjs [email]
 */
import { randomBytes, scrypt as _scrypt } from "node:crypto"
import { promisify } from "node:util"
import { PrismaClient } from "@prisma/client"

const scrypt = promisify(_scrypt)
const MIN_LENGTH = 12

async function hash(password) {
  const salt = randomBytes(16).toString("hex")
  const key = await scrypt(password, salt, 64)
  return salt + ":" + key.toString("hex")
}

const ETX = "", EOT = "", BS = "", DEL = ""

/**
 * Read a line from the terminal with echo off.
 *
 * A TTY is REQUIRED, deliberately. Accepting piped input would invite `echo hunter2 | ...`, which
 * puts the password straight back into shell history — the exact leak this exists to avoid. Run it
 * with `docker exec -it`.
 */
function prompt(question) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin
    if (!stdin.isTTY || typeof stdin.setRawMode !== "function") {
      return reject(new Error("no terminal — run with `docker exec -it` (a piped password lands in shell history)"))
    }
    process.stdout.write(question)
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding("utf8")
    let buf = ""
    const finish = (fn, arg) => {
      stdin.setRawMode(false)
      stdin.pause()
      stdin.removeListener("data", onData)
      process.stdout.write("\n")
      fn(arg)
    }
    const onData = chunk => {
      for (const ch of chunk) {
        if (ch === "\n" || ch === "\r" || ch === EOT) return finish(resolve, buf)
        if (ch === ETX) return finish(reject, new Error("cancelled"))
        if (ch === BS || ch === DEL) { buf = buf.slice(0, -1); continue }
        if (ch >= " ") buf += ch
      }
    }
    stdin.on("data", onData)
  })
}

const prisma = new PrismaClient()

async function main() {
  const email = process.argv[2] || "admin@systema.local"
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true, displayName: true, role: true },
  })
  if (!user) throw new Error(`no user with email ${email}`)

  console.log(`Setting the password for ${user.displayName} <${user.email}> (${user.role}).`)
  const first = await prompt("New password: ")
  if (first.length < MIN_LENGTH) throw new Error(`too short — ${MIN_LENGTH} characters minimum`)
  const second = await prompt("Again: ")
  if (first !== second) throw new Error("the two entries differ — nothing was changed")

  await prisma.user.update({ where: { id: user.id }, data: { hashedPassword: await hash(first) } })
  console.log(`✓ password set for ${user.email}. Existing session cookies are unaffected — sign out to test it.`)
}

main()
  .catch(err => { console.error("✗ " + err.message); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())
