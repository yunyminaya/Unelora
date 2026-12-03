# Goals: a bot moves them forward by itself

A bot keeps goals with the `goal` tool and is woken in the same conversation to move each forward.
The person sees, paces, limits, starts, pauses and removes them on the bot's Goals page.

## Automated checks

```sh
pnpm exec vitest run server/host/long-goals.test.ts server/outbound-hold.test.ts server/email/host.test.ts server/meetings/routes.test.ts src/components/bot-panel/GoalsPage.dom.test.ts
pnpm exec vitest run server/long-goals.e2e.test.ts
```

- `long-goals`: wakes once at its time and in the person's day; the strictest level of the goals
  that woke a bot holds until the person writes; plan, evidence, trials and lessons; at most eight
  wakes in 24 hours; proposals stay asleep; a run a restart cut off starts again; a damaged file
  comes back from its copy.
- `outbound-hold`: `prepare` refuses and `ask` asks, whatever the bot may otherwise send.
- `long-goals.e2e`: on a fixture with the fake engine, a turn keeps a goal, another bot cannot
  change it, the server restarts, and the bot is woken with nobody writing.

**What it does not prove:** what a real model does over days, and sends made from a terminal.
