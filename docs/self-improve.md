# Self-improvement agent

Unelora can watch its own repository and fix what fails, without ever deciding on its own what reaches the people who
use it. The agent proposes; the owner merges.

## How it works

1. **It hears the failure.** A GitHub webhook on the Unelora repository (events `check_run` and `workflow_run`) goes to
   one bot, the mechanic, through Unelora's signed webhooks (Settings, the bot's Webhooks). GitHub signs each delivery;
   a forged one is refused. No mail is read.
2. **It fixes on its own branch.** The mechanic, on the strongest model you have (claude-opus-5-5 for Claude), reads the
   failing check, finds the cause, and works on a branch named `unelora-fix/<topic>`, never on main.
3. **It proves the fix.** It runs the tests and the evaluator ("check before done"), then opens or updates a draft pull
   request with the before and after. One commit is one try.
4. **The guard holds the line.** `Self-improve guard` (`.github/workflows/self-improve-guard.yml`) checks every
   `unelora-fix/` pull request and fails it when it:
   - changes tests, evals, the evaluator, the safety brakes, the update and merge gate, CI, the test setup or the guard;
   - aims at a branch other than main;
   - takes more than 3 tries.
   It runs as `pull_request_target`, from main's copy, so a pull request cannot edit its way past it.
5. **The owner decides.** Nothing merges without the owner. Updating the app after a merge keeps its health check and
   automatic rollback (`deploy/update.sh`).

## Setting it up

1. On GitHub, protect main: require pull requests, and require the `Self-improve guard` and CI checks to pass.
2. In Unelora, make a bot for the work (for example "Mecánico"), give it the repository, and choose the model.
3. Add a GitHub webhook to that bot for `check_run` and `workflow_run`, with these instructions:

   > When a check on Unelora fails, find why. Fix it on a branch `unelora-fix/<short-topic>`, never on main, and never
   > change tests, evals, the evaluator, the safety brakes, the update gate or CI. Run the tests, then open or update a
   > draft pull request saying what failed, why, and what changed. If it still fails after 3 tries, stop and tell me.

## Automatic merge (off by default)

GitHub's own auto-merge can merge a `unelora-fix/` pull request once every required check passes, the guard included.
It is off until the owner turns it on for the repository and for each pull request. Leave it off until the mechanic's
pull requests have earned it.

## Keeping the encryption current

Reviewing Unelora's encryption is part of the mechanic's work, because attackers get better too. On its own branch,
it checks and proposes, never merges:

- the algorithms and versions in use: TLS settings, how keys and secrets are stored, how pairing codes and sessions are
  made, and any link that still allows plain http (today a LAN address may be used without encryption);
- key rotation: how old a key may get before it is replaced, and that a rotated key stops working;
- what changed in the advisories for the libraries that handle crypto.

Each finding becomes a draft pull request with what it changes and why, for the owner to merge. A change to encryption
that is already in use is always called out in the pull request's first line, so it is never a surprise.

<!-- prueba del guardián -->
