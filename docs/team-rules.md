# Team rules

Limits the owner and admins set for every bot on a server, in **Settings → Bots → Team rules**. A rule is about
commands, websites, a tool, or anything that sends or posts on someone's behalf, and then does one of three things:

- **Blocked**: the bot is refused and told which rule stopped it. No card is shown, so nobody can approve it.
- **A person does it, never a bot**: the bot is refused and told to say what the person should do themselves.
- **Ask every time**: a person decides on a card, even at Full access, with a saved allowance, or for a tool that
  never asks.

The strictest matching rule decides. A rule can name some bots only; with none named it is for every bot.
**What would happen?** tries a command, an address or a tool against the rules without running anything.

Every refusal is in the decision log with the rule's name. A rules file that can't be read holds every automatic
allow back, so a person decides on each action until it is repaired.

## What it can't reach

Like the safety floor, a rule acts where the action passes through Unelora: an engine's request for approval, and
the tools of engines Unelora runs itself (OpenAI-compatible and other API engines). It cannot see an engine that
never asks: Claude Code with permissions bypassed, Codex with approvals off, or an ACP agent in its own yolo mode.
For those, choose a level that asks.

Only the owner and admins can see or change the rules. On a Team Cloud the team's rules from the Admin still apply
as well.
