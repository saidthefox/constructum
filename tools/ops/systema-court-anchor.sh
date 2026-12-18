#!/usr/bin/env bash
# Retired before the shareable release: this legacy job minted new Chain authority, stored a raw
# court key beside mutable development source, and read a shared write token from the private Compose environment file.
set -euo pipefail
echo "RETIRED: daily court anchors are superseded by the canonical event record and checkpoint receipts; this entrypoint will not read a key or mutate Chain" >&2
exit 78
