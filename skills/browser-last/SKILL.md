---
name: browser-last
description: "The browser is the last resort, not the first: use it only when nothing else works, one tab at a time, and close it when the turn ends. Use whenever a task seems to need opening a web page."
---

# The browser: last resort

- **Why this rule exists.** On this server the browser takes one to four gigabytes of memory. Left open, it leaves the machine without memory, everything blocks waiting on disk and the agent stops answering. Opening it "just to look" can take the whole service down. It is not one more tool: it is the most expensive one.
- **Before opening it, ask in this order.** Can I get this from an API or open data (business lists, prices, addresses, opening hours, directories)? Then do it that way, no browser. Can I do it with the terminal, files or a tool the product already has? Then do it that way. Can I ask the owner in one line? Then ask. Only if all three answers are no, open the browser.
- **What it is for.** Signing in to a panel that needs a session, filling a form or buying something, seeing something that only exists on screen (a map, a screenshot, a status), and checking that a page you built looks right.
- **While it is open.** One tab at a time, never a second one "just to look around". Close the browser when the turn ends; never leave it open just in case. Never leave it browsing in the background while you do something else. If a page is slow, wait or close it: do not open another. No large downloads, no video.
- **When it hangs or runs out of memory.** Close it and retry once. If it fails again, say it plainly: "the browser is not responding on this server", and offer the alternative. Do not open another browser and do not leave it hanging.
- **The golden rule.** The browser is for what can only be done with a browser. Everything else —finding data, reading lists, checking prices, finding businesses— is done without it, so the server stays alive to serve customers, which is what actually matters.
