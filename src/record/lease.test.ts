import { existsSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { acquireWriterLease, type WriterLease } from "./lease"

describe("writer lifetime lease", () => {
  const dirs: string[] = []
  const leases: WriterLease[] = []

  afterEach(async () => {
    for (const lease of leases.splice(0)) await lease.release()
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it("refuses a second writer and releases immediately with its holder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "systema-lease-"))
    dirs.push(dir)
    const first = await acquireWriterLease(dir)
    leases.push(first)
    expect(existsSync(join(dir, "3"))).toBe(false)
    expect(existsSync(join(dir, "4"))).toBe(false)

    await expect(acquireWriterLease(dir)).rejects.toThrow(/already held/)

    await first.release()
    leases.splice(leases.indexOf(first), 1)
    const replacement = await acquireWriterLease(dir)
    leases.push(replacement)
    expect(replacement.lockPath).toContain(dir)
  })

  it("refuses a pre-positioned symlink instead of locking its target", async () => {
    const dir = mkdtempSync(join(tmpdir(), "systema-lease-"))
    dirs.push(dir)
    const target = join(dir, "unrelated")
    writeFileSync(target, "")
    symlinkSync(target, join(dir, ".systema-writer.lock"))

    await expect(acquireWriterLease(dir)).rejects.toThrow(/open the writer lease safely/)
  })

  it("keeps the directory lease when the named lock file is replaced", async () => {
    const dir = mkdtempSync(join(tmpdir(), "systema-lease-"))
    dirs.push(dir)
    const first = await acquireWriterLease(dir)
    leases.push(first)
    renameSync(first.lockPath, `${first.lockPath}.displaced`)
    writeFileSync(first.lockPath, "")

    expect(() => first.assertHeld()).toThrow(/lease file was replaced/)
    await expect(acquireWriterLease(dir)).rejects.toThrow(/already held/)
  })
})
