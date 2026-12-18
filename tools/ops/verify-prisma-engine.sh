#!/usr/bin/env bash
# Prove that the generated release client can load the exact Linux/OpenSSL ABI used in production.
set -Eeuo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$ROOT"

platform=$(node --unhandled-rejections=strict -e '
  require("@prisma/get-platform").getBinaryTargetForCurrentPlatform()
    .then(value => process.stdout.write(value))
')
[ "$platform" = debian-openssl-3.0.x ] \
  || { echo "Prisma detected unsupported release platform: $platform" >&2; exit 1; }

engine=node_modules/.prisma/client/libquery_engine-debian-openssl-3.0.x.so.node
[ -f "$engine" ] && [ ! -L "$engine" ] \
  || { echo "generated Prisma client lacks the exact OpenSSL 3 query engine" >&2; exit 1; }
if find -P node_modules/.prisma/client -maxdepth 1 -type f -name '*openssl-1.1*.so.node' -print -quit | grep -q .; then
  echo "generated Prisma client contains a forbidden OpenSSL 1.1 query engine" >&2
  exit 1
fi

links=$(ldd "$engine") || { echo "could not inspect generated Prisma engine linkage" >&2; exit 1; }
if grep -F 'not found' <<<"$links"; then
  echo "generated Prisma engine has an unresolved shared-library dependency" >&2
  exit 1
fi
grep -Eq 'libssl\.so\.3 => /' <<<"$links" \
  || { echo "generated Prisma engine is not linked to libssl.so.3" >&2; exit 1; }
grep -Eq 'libcrypto\.so\.3 => /' <<<"$links" \
  || { echo "generated Prisma engine is not linked to libcrypto.so.3" >&2; exit 1; }

ENGINE_PATH="$ROOT/$engine" node --unhandled-rejections=strict -e '
  require(process.env.ENGINE_PATH)
  const { PrismaClient } = require("@prisma/client")
  const client = new PrismaClient()
  client.$disconnect().catch(error => { throw error })
'
printf 'VERIFIED Prisma platform %s and loadable OpenSSL 3 engine\n' "$platform"
