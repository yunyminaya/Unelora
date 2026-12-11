# Code jobs on any model

A bot whose engine is a model reached straight through its API (the Other engine with OpenRouter, Ollama or LM Studio,
Groq, Cerebras, Mistral, xAI and the like) gets screen and file tools, but no terminal, no precise edits and no code
search. Pi, Codex and Claude are coding engines, and they can run many of those same models.

When such a bot gets code work (several files, installing, running tests, git), it opens a job on itself with
`start_thread` and `for_code: true`. The server picks the same model on a coding engine set up here:

| Where the model lives | Coding engines tried, in order |
| --- | --- |
| A server on this computer (Ollama, LM Studio, oMLX and the others in `local-inject.ts`) | Pi, then Codex, then Claude, by their local-model ids |
| OpenRouter, Groq, Cerebras, Mistral, MiniMax, xAI | Pi, under its `provider/model` id; Pi needs its own key for that provider |

The first one that lists the model and that the bot may open a thread on is used. Nothing else changes:

- The bot's own engine and model stay as they are; only that job runs on the coding engine.
- The job is a thread of the bot's own, so it starts at the level its own threads start at, asks for the same
  approvals, and runs in the same bot box.
- With `report_back: true` its result comes back to the conversation that opened it.
- A bot already on a coding engine keeps its own model.

When no coding engine here runs the model, the tool says so and names what would: set up Pi with the same provider key
or local server (Codex or Claude can also run a local server's models). The bot can still pick a coding model from
`list_models` for that job.

The code is `server/host/coding-route.ts`.
