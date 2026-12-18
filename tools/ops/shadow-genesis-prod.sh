#!/usr/bin/env bash
# Production has crossed the event-record cut. Re-cutting genesis now would replace canonical
# history, so the old admin endpoint wrapper is intentionally absent from the release surface.
set -euo pipefail
echo "RETIRED: production genesis is canonical history and cannot be re-cut by an operational helper" >&2
exit 78
