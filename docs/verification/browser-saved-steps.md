# Saved browser steps and page tables

Design: [saved browser steps](../superpowers/specs/2026-12-15-browser-saved-steps-design.md).

## What it proves

- A browser request that ends well marks its reply `savedSteps.learned` with `browser`, and the same words then run the
  steps with exactly one engine start, whose prompt holds the page as it is now.
- With Saved steps off, the AI gets the plain request. When the page changed, the AI gets what ran and what failed, and
  the steps are gone.
- `agent_browser_table` reads tables, rows that span and repeated lists from a real page, skips hidden rows and form
  fields, and saves every row as CSV.

## Run

The end-to-end check starts its own server, data folder, shop page and Chrome. `OMB_CDP_E2E=1` uses the installed Google
Chrome; without it or `OMB_CDP_CHROME` those suites skip.

```sh
OMB_CDP_E2E=1 pnpm exec vitest run server/saved-steps server/browser/page-tables.test.ts server/browser/checklist.e2e.test.ts
```

## Not proven

Windows, the agent-browser engine beyond opening addresses, and real AI models: the engine is the repository's fake.
