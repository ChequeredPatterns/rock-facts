# Rock Factory Central

An operations dashboard for The Rock Factory. It shows jobs, crew and
follow-ups from On Rent Events, Streak, Connecteam, Google Calendar and Gmail
in one place.

The project-specific sections below the beads block take precedence over
the beads block where they disagree.

<!-- BEGIN BEADS INTEGRATION v:1 profile:minimal hash:1105d646 -->
## Beads Issue Tracker

This project uses **bd (beads)** for issue tracking. Run `bd prime` to see full workflow context and commands.

### Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work
bd close <id>         # Complete work
```

### Rules

- Use `bd` for ALL task tracking — do NOT use TodoWrite, TaskCreate, or markdown TODO lists
- Run `bd prime` for detailed command reference and session close protocol
- Use `bd remember` for persistent knowledge — do NOT use MEMORY.md files

**Architecture in one line:** issues live in a local Dolt DB; sync uses `refs/dolt/data` on your git remote; `.beads/issues.jsonl` is a passive export. See https://github.com/gastownhall/beads/blob/main/docs/core-concepts/sync-concepts.md for details and anti-patterns.

## Agent Context Profiles

The managed Beads block is task-tracking guidance, not permission to override repository, user, or orchestrator instructions.

- **Conservative (default)**: Use `bd` for task tracking. Do not run git commits, git pushes, or Dolt remote sync unless explicitly asked. At handoff, report changed files, validation, and suggested next commands.
- **Minimal**: Keep tool instruction files as pointers to `bd prime`; use the same conservative git policy unless active instructions say otherwise.
- **Team-maintainer**: Only when the repository explicitly opts in, agents may close beads, run quality gates, commit, and push as part of session close. A current "do not commit" or "do not push" instruction still wins.

## Session Completion

This protocol applies when ending a Beads implementation workflow. It is subordinate to explicit user, repository, and orchestrator instructions.

1. **File issues for remaining work** - Create beads for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - Close finished work, update in-progress items
4. **Handle git/sync by active profile**:
   ```bash
   # Conservative/minimal/default: report status and proposed commands; wait for approval.
   git status

   # Team-maintainer opt-in only, unless current instructions forbid it:
   git pull --rebase
   git push
   git status
   ```
5. **Hand off** - Summarize changes, validation, issue status, and any blocked sync/commit/push step

**Critical rules:**
- Explicit user or orchestrator instructions override this Beads block.
- Do not commit or push without clear authority from the active profile or the current user request.
- If a required sync or push is blocked, stop and report the exact command and error.
<!-- END BEADS INTEGRATION -->


## How beads persists in THIS repo (overrides the block above)

Cloud sessions start from a fresh clone every time. The Dolt database in
`.beads/embeddeddolt/` is gitignored, and `sync.remote` is deliberately unset,
so there is no `refs/dolt/data` sync here. **`.beads/issues.jsonl` is the
store**, and it holds issues and memories together.

- Session start: `.claude/hooks/beads-session-start.sh` installs `bd` (cloud
  sessions only, pinned version), runs `bd bootstrap` to rebuild the database
  from the JSONL, then `bd prime`.
- **Before every commit that touches beads, run:**

  ```bash
  bd export --include-memories -o .beads/issues.jsonl
  ```

  A plain `bd export`, or `export.auto`, leaves memories out. Committing that
  output would delete every memory from git. `export.auto` is off for this
  reason.
- Git hooks from `bd init` are uninstalled on purpose. `prepare-commit-msg`
  appends trailers after the required commit attribution lines.

## This repository is PUBLIC

Everything committed is world-readable, including commit messages and every
issue and memory in `.beads/issues.jsonl`. Never put API keys, passwords,
tokens, account or scheduler IDs, client names or personal data in code,
tests, docs, commits or beads. Secrets live only in Netlify environment
variables and the Claude cloud environment's variables.

## Build & Test

```bash
npm install
npm run typecheck   # tsc --noEmit
npm test            # node:test via tsx — NOT vitest
npm run build       # next build; must pass, Netlify runs the same
```

Run all three before pushing. Don't pipe `tsc` through `tail` and judge by
the exit code, because `tail` succeeds even when `tsc` fails.

Live connector checks (read-only, need the keys in the environment):
`npm run verify:onrent`, `npm run verify:connecteam`, `npm run verify:streak`.

## Architecture Overview

Next.js 15 (App Router) dashboard, deployed on Netlify from `main`. It reads
from five systems that share no common ID: On Rent Events (Current RMS),
Streak, Connecteam, Google Calendar and Gmail. It merges their records into
one job timeline and an action list.

- `src/lib/connectors/*`: one per system. Each returns `PartialJob`s.
- `src/lib/matcher.ts`: clusters partial jobs into jobs by job ref
  (`RF-1234`), then by client name, email and date.
- `src/lib/aggregate.ts`: fetch window (30 days back, 120 ahead), runs the
  connectors, matches, builds actions.
- `src/lib/auth/viewer.ts` + `src/middleware.ts`: the viewer gate. It is
  open with no keys, locked with keys but no login, and enforced otherwise.
- `src/app/setup`: plain-language connection status for non-technical
  staff.

## Conventions & Patterns

- Treat vendor API data as untrusted shapes. Fields documented as strings
  are not always strings, so check types at runtime.
- Status mapping matches on names, not numeric codes. Test negative cases
  first, because "not accepted" contains "accepted".
- Secrets are server-side only. The UI gets connection status, never keys.
- Write `SETUP.md` and the `/setup` page for someone who has never used a
  terminal.
