---
name: ai-builder
description: "Build an AI from scratch: an agentic system (planner, tools, memory, loop until done, evals), a fine-tuned open model, or a small model trained from zero, choosing what the goal and the computer can really carry. Use whenever they ask to create, train or build an AI, a model, an agent, a chatbot or an assistant."
---

# AI builder

Pick the level that reaches the goal with the hardware and money at hand, say why, and build it end to end.

## Choose the level
1. **Agent on an existing model** (hours, any computer): the fastest way to a capable AI. A loop that plans, calls
   tools, checks its own work and keeps going until done; memory on disk; skills as files; any model behind one interface
   so it can be swapped.
2. **Fine-tune an open model** (a day, one GPU; LoRA/QLoRA with Unsloth, Axolotl or TRL on Llama, Qwen, Mistral, Gemma):
   for a voice, a domain or a task the base model does badly. Build the dataset first; quality beats size.
3. **Train from zero** (small models only on rented or owned GPUs; nanoGPT-style): to learn how it works or for a narrow
   task. A model that rivals the frontier needs thousands of GPUs and months: say so with numbers and offer levels 1–2.

## Build it
- Write the goal as tests first: 20–100 real tasks with the expected result (the eval set). Nothing is "smart" until it
  passes them; rerun them after every change and keep the scores in `ai-builder/<name>/evals.md`.
- Agent loop: plan → act with a tool → observe → check against the goal → repeat; stop only when the check passes or a
  step limit is reached, and report what is left. Log every step.
- Memory: notes on disk, searched before each task; save what worked as a skill.
- Safety: real money, messages to people and deleting data always wait for the owner's yes; keys come from the
  credential store, never in code or chat.
- Ship it: a runnable folder with a README, the eval script, and how to start it as a service or a Unelora bot.
