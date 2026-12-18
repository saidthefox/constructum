import { realpathSync, statSync, type Stats } from "node:fs"
import { dirname } from "node:path"

/**
 * A credential file is private when nobody but its owner can read it (mode 0400/0600), with one
 * exception: systemd >= 254 hands `LoadCredential=` files to a unit as root-owned 0440 files (the
 * unit's user reads them through an ACL) inside a root-owned, non-world-accessible per-unit
 * credentials directory. That exact shape is accepted; nothing else is. Mirrors
 * `credential_effective_mode` in the shell operator scripts.
 */
export interface CredentialFs {
  realpathSync(path: string): string
  statSync(path: string): Pick<Stats, "mode" | "uid">
}

const nodeFs: CredentialFs = { realpathSync: (p) => realpathSync(p), statSync: (p) => statSync(p) }

export function isPrivateCredentialFile(
  path: string,
  stat: Pick<Stats, "mode" | "uid">,
  env: Readonly<Record<string, string | undefined>> = process.env,
  fs: CredentialFs = nodeFs,
): boolean {
  if ((stat.mode & 0o077) === 0) return true
  const credentialsDirectory = env.CREDENTIALS_DIRECTORY
  if (!credentialsDirectory || (stat.mode & 0o777) !== 0o440 || stat.uid !== 0) return false
  try {
    const directory = fs.realpathSync(credentialsDirectory)
    const directoryStat = fs.statSync(directory)
    return (
      dirname(fs.realpathSync(path)) === directory &&
      directoryStat.uid === 0 &&
      (directoryStat.mode & 0o007) === 0
    )
  } catch {
    return false
  }
}
