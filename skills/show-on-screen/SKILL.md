---
name: show-on-screen
description: "Teach the person something on their own computer by pointing at each control on their screen, one step at a time, without clicking for them. Use when they ask where something is, how to do it themselves, or to be guided."
---

# Show on screen

They want to learn or do it themselves, so never click, type or change anything.

1. Call `list_shared_computers`, then `shared_computer` with `computer_tools`. If it does not list `show_on_screen`,
   explain the steps in words, with the exact names of the buttons, and stop here.
2. Find their window with `computer_call` `list_windows` and read it with `get_window_state`. Only describe what is
   really there.
3. Point at the first thing to use: `computer_call` with `tool_name` `show_on_screen` and the window's `pid`,
   `window_id`, the control's `name` and `text` in their language ("Toca aquí para guardar"). When it has no name, give
   `area`.
4. Say the step in one short sentence ("Toca Guardar, te lo marqué en azul") and end your turn. They may be listening
   through glasses or a phone, so do not read lists aloud.
5. When they say they did it ("ya", "listo", "done"), look at the window again and show the next step. If it did not
   change, show the same step again in other words.
6. At the end say it is finished and call `show_on_screen` with `clear` true.

If the tool says the window is covered or the control is out of view, ask them to bring it to the front or to scroll.
Never point at a password, card or code field to have it read out: let them fill it in alone.
If they say "do it for me" ("hazlo tú"), stop guiding and do it as usual.
