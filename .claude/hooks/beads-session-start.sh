#!/usr/bin/env bash
# Load beads (bd) issue tracking and memories at the start of a session.
#
# Cloud sessions start from a fresh clone every time, with no bd binary and no
# local database. The database itself (.beads/embeddeddolt/) is not in git;
# .beads/issues.jsonl is, and it carries both issues and memories. So:
#
#   1. install bd if missing (cloud sessions only, pinned version)
#   2. rebuild the database from .beads/issues.jsonl if there isn't one
#   3. print bd's context so the session starts knowing open work + memories
#
# Everything except step 3 writes to stderr: SessionStart stdout is fed to the
# model, and `bd prime --hook-json` must be the only thing on it.
#
# Never fails the session: any problem is reported and the hook exits 0.

BD_VERSION="1.3.4"

cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/../..}" || exit 0

if ! command -v bd >/dev/null 2>&1; then
  if [ "${CLAUDE_CODE_REMOTE:-}" = "true" ]; then
    npm install -g "@beads/bd@${BD_VERSION}" >&2 ||
      { echo "beads: could not install bd; skipping" >&2; exit 0; }
  else
    # On someone's own machine, don't install global packages behind their back.
    echo "beads: bd not installed. Install with: npm install -g @beads/bd@${BD_VERSION}" >&2
    exit 0
  fi
fi

if [ ! -d .beads/embeddeddolt ]; then
  bd bootstrap --non-interactive >&2 ||
    { echo "beads: bootstrap failed; run 'bd doctor'" >&2; exit 0; }
fi

bd prime --hook-json 2>/dev/null || exit 0
