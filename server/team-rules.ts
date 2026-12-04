// Team rules: limits the owner and admins set for every bot on this server. A rule blocks a kind of action, says a person
// does it rather than a bot, or makes it ask every time, whatever a level, a saved allowance or Full access would do.
// Security: rules only restrict, a block or a person-only rule is enforced before any card, an ask rule beats every
// automatic allow, and the bot is told which rule stopped it. Like the safety floor, a rule cannot reach an engine that
// never asks: Claude Code under bypassPermissions, Codex with approvals off, an ACP agent in its own yolo mode.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

import { isOutboundTool } from "../shared/outbound.ts";
import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";
import { parseJson } from "./schema.ts";

export const TEAM_RULES_MAX = 200;
export const TEAM_RULE_WILDCARDS = 8;
const MATCHED_MAX = 8_000;
export const TEAM_RULE_KINDS = ["shell", "tool", "web", "outbound"] as const;
export const TEAM_RULE_EFFECTS = ["block", "person", "ask"] as const;
export type TeamRuleKind = (typeof TEAM_RULE_KINDS)[number];
export type TeamRuleEffect = (typeof TEAM_RULE_EFFECTS)[number];

const ruleInputSchema = z.object({
  name: z.string().trim().min(1, "give the rule a name").max(100),
  kind: z.enum(TEAM_RULE_KINDS),
  /** shell: words in the command; tool: the tool's name; web: a site's host. `*` matches anything. Empty: every one. */
  pattern: z.string().trim().max(300).refine((value) => value.split("*").length - 1 <= TEAM_RULE_WILDCARDS, `use at most ${TEAM_RULE_WILDCARDS} * in a pattern`).default(""),
  effect: z.enum(TEAM_RULE_EFFECTS),
  /** Empty: every bot. */
  bots: z.array(z.string().regex(/^[\w-]{1,128}$/)).max(500).default([]),
  enabled: z.boolean().default(true),
}).strict();
const ruleSchema = ruleInputSchema.extend({ id: z.string().regex(/^r[0-9a-z]{6,20}$/), createdAt: z.number().int() });
const fileSchema = z.object({ version: z.literal(1), rules: z.array(ruleSchema).max(TEAM_RULES_MAX) });

export type TeamRule = z.output<typeof ruleSchema>;
export type TeamRuleInput = z.input<typeof ruleInputSchema>;

/** One action a bot is about to take, as far as it is known. */
export interface TeamAction {
  botId?: string;
  tool: string;
  command?: string;
  summary?: string;
  input?: Record<string, unknown>;
}

export interface TeamVerdict {
  effect: TeamRuleEffect;
  rule: Pick<TeamRule, "id" | "name">;
  /** The line a person sees. */
  line: string;
  /** What the bot is told in place of an approval. */
  reason: string;
}

export class TeamRuleError extends Error {
  readonly status = 400;
}

const SEVERITY: Record<TeamRuleEffect, number> = { block: 3, person: 2, ask: 1 };

/** `*` matches any run of characters. Linear in the text for each pattern, so no pattern can stall a check. */
export function wildcardMatch(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let star = -1;
  let resume = 0;
  while (t < text.length) {
    if (p < pattern.length && pattern[p] === "*") {
      star = p++;
      resume = t;
    } else if (p < pattern.length && pattern[p] === text[t]) {
      p++;
      t++;
    } else if (star >= 0) {
      p = star + 1;
      t = ++resume;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === "*") p++;
  return p === pattern.length;
}

function glob(pattern: string, anchored: boolean): { test(text: string): boolean } {
  const body = pattern.toLowerCase().replace(/\s+/g, " ").replace(/\*+/g, "*");
  const whole = anchored ? body : `*${body}*`;
  return { test: (text) => wildcardMatch(whole, text) };
}

const URL_IN_TEXT = /\bhttps?:\/\/[^\s"'<>)]+/gi;
const BARE_HOST_KEYS = ["url", "uri", "href", "link", "page", "address", "website", "site", "domain", "host"];

/** Every site the action names: URLs in its arguments, command or summary, and bare host arguments. */
export function hostsOf(action: TeamAction): string[] {
  const texts: string[] = [action.command ?? "", action.summary ?? ""];
  const hosts = new Set<string>();
  for (const [key, value] of Object.entries(action.input ?? {})) {
    if (typeof value !== "string") continue;
    texts.push(value);
    if (BARE_HOST_KEYS.includes(key.toLowerCase()) && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(value.trim())) hosts.add(value.trim().toLowerCase());
  }
  for (const text of texts) {
    for (const found of text.matchAll(URL_IN_TEXT)) {
      try { hosts.add(new URL(found[0]).hostname.toLowerCase()); } catch { /* not a URL after all */ }
    }
  }
  return [...hosts];
}

function commandOf(action: TeamAction): string | undefined {
  if (action.command?.trim()) return action.command;
  for (const key of ["command", "cmd"]) {
    const value = action.input?.[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return undefined;
}

const bareTool = (tool: string) => tool.split("__").at(-1) ?? tool;

export function ruleMatches(rule: Pick<TeamRule, "kind" | "pattern" | "bots" | "enabled">, action: TeamAction): boolean {
  if (!rule.enabled) return false;
  if (rule.bots.length > 0 && (!action.botId || !rule.bots.includes(action.botId))) return false;
  const pattern = rule.pattern.trim();
  switch (rule.kind) {
    case "shell": {
      const command = commandOf(action);
      return command !== undefined && (!pattern || glob(pattern, false).test(command.slice(0, MATCHED_MAX).toLowerCase().replace(/\s+/g, " ")));
    }
    case "tool": {
      if (!pattern) return true;
      const exact = glob(pattern, true);
      return exact.test(action.tool.toLowerCase()) || exact.test(bareTool(action.tool).toLowerCase());
    }
    case "web": {
      const hosts = hostsOf(action);
      if (!pattern) return hosts.length > 0;
      const site = pattern.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
      const exact = glob(site, true);
      return hosts.some((host) => exact.test(host) || (!site.includes("*") && host.endsWith(`.${site}`)));
    }
    case "outbound":
      return isOutboundTool(action.tool, action.summary) && (!pattern || glob(pattern, true).test(bareTool(action.tool).toLowerCase()));
  }
}

function verdictOf(rule: TeamRule): TeamVerdict {
  const line = rule.effect === "block" ? `Blocked by a team rule: ${rule.name}`
    : rule.effect === "person" ? `A team rule says a person does this, not a bot: ${rule.name}`
      : `A team rule asks every time: ${rule.name}`;
  const advice = rule.effect === "block" ? "Do not try another way to do the same thing; tell the person it is blocked."
    : rule.effect === "person" ? "Do not do it; tell the person exactly what to do themselves."
      : "A person decides on a card.";
  return { effect: rule.effect, rule: { id: rule.id, name: rule.name }, line, reason: `${line}. ${advice}` };
}

/** The strictest enabled rule that matches, or null. */
export function decide(rules: readonly TeamRule[], action: TeamAction): TeamVerdict | null {
  let found: TeamRule | undefined;
  for (const rule of rules) {
    if (ruleMatches(rule, action) && (!found || SEVERITY[rule.effect] > SEVERITY[found.effect])) found = rule;
  }
  return found ? verdictOf(found) : null;
}

export class TeamRules {
  readonly #file: string;
  readonly #now: () => number;
  #rules: TeamRule[] = [];
  #unreadable = false;

  constructor(options: { file?: string; now?: () => number } = {}) {
    this.#file = options.file ?? join(DATA_DIR, "team-rules.json");
    this.#now = options.now ?? Date.now;
    try {
      const parsed = fileSchema.safeParse(parseJson(readFileSync(this.#file, "utf8")));
      if (!parsed.success) throw parsed.error;
      this.#rules = parsed.data.rules;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.#unreadable = true;
        console.error(`team rules: ${this.#file} could not be read, so every action that asks waits for a person until it is repaired`);
      }
    }
  }

  list(): TeamRule[] {
    return this.#rules.map((rule) => ({ ...rule, bots: [...rule.bots] }));
  }

  /** A rules file that can't be read holds every automatic allow back: a person decides until it is repaired. */
  decide(action: TeamAction): TeamVerdict | null {
    if (this.#unreadable) return { effect: "ask", rule: { id: "unreadable", name: "team rules could not be read" }, line: "The team rules could not be read", reason: "The team rules could not be read. A person decides on a card." };
    return decide(this.#rules, action);
  }

  /** What would happen, without anything happening: the rule that decides, or null when none does. */
  whatIf(action: unknown): TeamVerdict | null {
    const parsed = z.object({
      botId: z.string().regex(/^[\w-]{1,128}$/).optional(),
      tool: z.string().trim().max(200).default(""),
      command: z.string().max(4_000).optional(),
      url: z.string().max(2_000).optional(),
    }).strict().safeParse(action);
    if (!parsed.success) throw new TeamRuleError(parsed.error.issues[0]?.message ?? "invalid action");
    const { url, ...rest } = parsed.data;
    const tool = rest.tool || (rest.command ? "Bash" : url ? "browser_navigate" : "");
    if (!tool) throw new TeamRuleError("give a tool, a command or an address to try");
    return decide(this.#rules, { ...rest, tool, ...(url ? { input: { url } } : {}) });
  }

  #save(): void {
    if (this.#unreadable) throw new TeamRuleError("team-rules.json could not be read. Repair or remove it and restart Unelora before changing the rules.");
    mkdirSync(dirname(this.#file), { recursive: true });
    writeFileAtomic(this.#file, JSON.stringify({ version: 1, rules: this.#rules }, null, 2));
  }

  #parse(input: unknown): z.output<typeof ruleInputSchema> {
    const parsed = ruleInputSchema.safeParse(input);
    if (!parsed.success) throw new TeamRuleError(parsed.error.issues[0]?.message ?? "invalid rule");
    if (parsed.data.kind === "tool" && !parsed.data.pattern) throw new TeamRuleError("name the tool the rule is about");
    return parsed.data;
  }

  add(input: unknown): TeamRule {
    if (this.#rules.length >= TEAM_RULES_MAX) throw new TeamRuleError(`a server keeps at most ${TEAM_RULES_MAX} team rules`);
    const rule: TeamRule = { ...this.#parse(input), id: `r${this.#now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, createdAt: this.#now() };
    this.#rules = [...this.#rules, rule];
    this.#save();
    return rule;
  }

  update(id: string, input: unknown): TeamRule | null {
    const at = this.#rules.findIndex((rule) => rule.id === id);
    if (at === -1) return null;
    const rule: TeamRule = { ...this.#rules[at]!, ...this.#parse(input) };
    this.#rules = this.#rules.with(at, rule);
    this.#save();
    return rule;
  }

  remove(id: string): boolean {
    if (!this.#rules.some((rule) => rule.id === id)) return false;
    this.#rules = this.#rules.filter((rule) => rule.id !== id);
    this.#save();
    return true;
  }
}

let bound: Pick<TeamRules, "decide"> = { decide: () => null };

/** Binds the server's rules at startup, so every gate reads the live set. */
export function bindTeamRules(rules: Pick<TeamRules, "decide">): void {
  bound = rules;
}

/** The rule that decides this action now, or null. */
export function teamVerdict(action: TeamAction): TeamVerdict | null {
  return bound.decide(action);
}
