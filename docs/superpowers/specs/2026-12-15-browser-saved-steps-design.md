# Saved browser steps and page tables

Two additions to the bots' browser. The ideas (replaying cached actions, structured extraction) are common to browser
agents; no code from another project is used.

## Saved browser steps

**Goal.** A browser request sent again with the same words costs one AI start instead of one per click, on every system
Unelora's server runs on.

**How.** While the AI works on a person's own request, the browser door (`POST /api/internal/browser/mcp`) notes each
call and answer. When the request ends well, the part that can run again is saved in `bots/<id>/saved-browser-steps.json`
with each element named by role and accessible name, never by ref, selector or point. The same request later runs those
steps through the same door, with the turn's own capability, and then starts the AI once with the page's text as marked
data. The AI answers from it, or goes on with what is missing.

Because the AI always finishes, a saved part may be short. It ends at the first call that is not safe to repeat.

**Security invariants** (`browser-rules.ts`, checked when saving, when reading the file and before running):

- no final action (send, buy, pay, delete, publish…) and no secret or masked field, in any language the app ships;
- typed words come from the person's request; only a search field is submitted;
- no script, upload, drag, dialog, point, CSS selector or checkbox click; no address with sign-in details or one-time values;
- the request must not depend on the moment ("this", "tomorrow"); for "newest" or "cheapest", what the AI picked is not saved;
- Full access repeats any saved step; Auto only steps that look (open, follow a link, scroll, search); Ask never;
- tool permissions, a person holding the browser, Stop and the Saved steps switch apply as they do to the AI;
- page text reaches the AI defused, inside an untrusted-data block.

A step that fails hands over to the AI with what already ran, and the steps are forgotten, so the next run can be saved.

**Approaches considered.** Answering with no AI, as computer steps do, would repeat an old answer about a page that
changed. Saving only whole requests would refuse most of them for one final click.

## Page tables

`agent_browser_table` reads a page's tables and repeated lists as CSV rows with links, in pages, and can save all of them
as a file. It runs in the page's isolated world, never reads form fields, and defuses cells a spreadsheet would run as a
formula. It belongs to Unelora's own Chrome engine; the older agent-browser engine does not have it.
