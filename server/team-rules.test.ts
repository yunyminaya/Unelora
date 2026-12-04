import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { autoVerdict } from "./auto-approve.ts";
import type { RequestOutcome } from "./contracts.ts";
import { createChatToolApproval } from "./drivers/chat-tool-approval.ts";
import { requiredScope } from "./request-auth.ts";
import { heldByTeamRule, refusedByTeamRule } from "./team-rules-gate.ts";
import { bindTeamRules, hostsOf, TeamRules, wildcardMatch, type TeamRuleInput } from "./team-rules.ts";

const folders: string[] = [];
afterEach(() => {
  bindTeamRules({ decide: () => null });
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function rulesWith(...inputs: TeamRuleInput[]): TeamRules {
  const folder = mkdtempSync(join(tmpdir(), "team-rules-"));
  folders.push(folder);
  const rules = new TeamRules({ file: join(folder, "team-rules.json") });
  for (const input of inputs) rules.add(input);
  bindTeamRules(rules);
  return rules;
}

const request = (extra: Record<string, unknown>) => ({ type: "request.opened", threadId: "t1", requestId: "q1", turnId: "u1", tool: "Bash", summary: "", requestType: "permission", ...extra }) as never;

describe("team rules", () => {
  it("catches a command with extra spaces, and refuses a pattern with too many wildcards", () => {
    const rules = rulesWith({ name: "Never push", kind: "shell", pattern: "git push", effect: "block" });
    expect(rules.decide({ tool: "Bash", command: "git   push\torigin main" })?.effect).toBe("block");
    expect(() => rules.add({ name: "Slow", kind: "shell", pattern: "a*".repeat(20), effect: "block" })).toThrow(/at most 8/);
    const started = performance.now();
    rulesWith({ name: "Many", kind: "shell", pattern: "a*a*a*a*a*a*a*b", effect: "block" }).decide({ tool: "Bash", command: "a".repeat(50_000) });
    expect(performance.now() - started).toBeLessThan(2_000);
    expect([wildcardMatch("*.acme.com", "mail.acme.com"), wildcardMatch("git*push", "git push"), wildcardMatch("a*b", "ab"), wildcardMatch("", "")]).toEqual([true, true, true, true]);
    expect([wildcardMatch("*.acme.com", "acme.com"), wildcardMatch("a*b", "abc"), wildcardMatch("abc", "ab"), wildcardMatch("", "x")]).toEqual([false, false, false, false]);
  });

  it("matches shell words, tool names, sites and outbound tools, only for the bots named", () => {
    const rules = rulesWith(
      { name: "No deleting", kind: "shell", pattern: "rm -rf*", effect: "block" },
      { name: "Email waits", kind: "tool", pattern: "*send_email", effect: "ask" },
      { name: "No bank", kind: "web", pattern: "bank.example", effect: "block" },
      { name: "Sales posts", kind: "outbound", pattern: "", effect: "person", bots: ["sales"] },
    );
    expect(rules.decide({ tool: "Bash", command: "cd /tmp && RM -RF build" })?.rule.name).toBe("No deleting");
    expect(rules.decide({ tool: "Bash", command: "ls" })).toBeNull();
    expect(rules.decide({ tool: "mcp__gmail__send_email" })?.effect).toBe("ask");
    expect(rules.decide({ tool: "browser_navigate", input: { url: "https://login.bank.example/home" } })?.effect).toBe("block");
    expect(rules.decide({ tool: "browser_navigate", input: { url: "https://notbank.example" } })).toBeNull();
    expect(rules.decide({ botId: "sales", tool: "post_tweet" })?.effect).toBe("person");
    expect(rules.decide({ botId: "support", tool: "post_tweet" })).toBeNull();
  });

  it("lets the strictest rule decide", () => {
    const rules = rulesWith(
      { name: "Ask on shell", kind: "shell", pattern: "", effect: "ask" },
      { name: "Never push", kind: "shell", pattern: "git push", effect: "block" },
    );
    expect(rules.decide({ tool: "Bash", command: "git push origin main" })?.rule.name).toBe("Never push");
    expect(rules.decide({ tool: "Bash", command: "git status" })?.rule.name).toBe("Ask on shell");
  });

  it("answers what would happen without changing anything", () => {
    const rules = rulesWith({ name: "No bank", kind: "web", pattern: "*.bank.example", effect: "block" });
    expect(rules.whatIf({ url: "https://www.bank.example" })).toMatchObject({ effect: "block", rule: { name: "No bank" } });
    expect(rules.whatIf({ command: "ls" })).toBeNull();
    expect(() => rules.whatIf({})).toThrow(/tool, a command or an address/);
    expect(rules.list()).toHaveLength(1);
  });

  it("keeps rules across a restart, changes and removes them, and refuses bad ones", () => {
    const rules = rulesWith({ name: "One", kind: "shell", pattern: "sudo", effect: "block" });
    const [first] = rules.list();
    expect(rules.update(first!.id, { name: "One", kind: "shell", pattern: "sudo", effect: "ask" })?.effect).toBe("ask");
    const again = new TeamRules({ file: join(folders[0]!, "team-rules.json") });
    expect(again.list()).toMatchObject([{ name: "One", effect: "ask" }]);
    expect(() => again.add({ name: "", kind: "shell", effect: "block" } as never)).toThrow(/name/);
    expect(() => again.add({ name: "x", kind: "tool", effect: "block" })).toThrow(/tool/);
    expect(again.remove(first!.id)).toBe(true);
    expect(again.list()).toEqual([]);
  });

  it("holds every automatic allow back while the rules file can't be read", () => {
    const folder = mkdtempSync(join(tmpdir(), "team-rules-"));
    folders.push(folder);
    writeFileSync(join(folder, "team-rules.json"), "{ not json");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const rules = new TeamRules({ file: join(folder, "team-rules.json") });
    expect(rules.decide({ tool: "Read" })?.effect).toBe("ask");
    expect(() => rules.add({ name: "x", kind: "shell", effect: "block" })).toThrow(/could not be read/);
  });

  it("makes Full access ask, and refuses a blocked command before any card", async () => {
    rulesWith({ name: "Ask on shell", kind: "shell", pattern: "", effect: "ask" }, { name: "Never push", kind: "shell", pattern: "git push", effect: "block" });
    expect(heldByTeamRule(request({ command: { command: "ls" } }), "b1", autoVerdict("full", "Bash"))).toEqual({ approve: null, source: "team-rule" });
    const respondToRequest = vi.fn(async (): Promise<RequestOutcome> => "rejected");
    const said: string[] = [];
    const release = vi.fn();
    const refused = refusedByTeamRule({ event: request({ commandLine: "git push" }), requestId: "q1", bot: { id: "b1", name: "Ana" },
      adapter: { respondToRequest, interruptTurn: vi.fn() }, say: (message) => said.push(message.tool.name), release });
    expect(refused).toBe(true);
    expect(said).toEqual(["notice: Blocked by a team rule: Never push"]);
    await vi.waitFor(() => expect(release).toHaveBeenCalled());
    expect(respondToRequest).toHaveBeenCalledWith("t1", "q1", { behavior: "deny", message: expect.stringContaining("Never push") });
    expect(refusedByTeamRule({ event: request({ commandLine: "ls" }), requestId: "q1", bot: { id: "b1", name: "Ana" }, adapter: undefined, say: () => {}, release })).toBe(false);
  });

  it("refuses or asks in a runtime that runs its own tools, whatever Full access or a kept allow says", () => {
    rulesWith({ name: "Email waits", kind: "tool", pattern: "send_email", effect: "ask" }, { name: "No bank", kind: "web", pattern: "bank.example", effect: "block" });
    const approval = createChatToolApproval({ signal: new AbortController().signal, open: () => {}, resolved: () => {}, openQuestion: () => {}, resolvedQuestion: () => {}, granted: new Set(["mail"]) });
    const browse = { title: "browser_navigate", input: { url: "https://bank.example" }, ask: false };
    expect(approval.floored({ full: true, threadId: "t1", botId: "b1", shown: browse })?.line).toBe("Blocked by a team rule: No bank");
    const mail = { title: "send_email", input: {}, ask: true, grant: "mail" };
    expect(approval.floored({ full: true, threadId: "t1", botId: "b1", shown: mail })).toBeNull();
    expect(approval.teamAsks({ botId: "b1", shown: mail })).toBe(true);
    expect(approval.teamAsks({ botId: "b1", shown: { title: "read_file", input: {}, ask: false } })).toBe(false);
  });

  it("finds the sites an action names", () => {
    expect(hostsOf({ tool: "x", command: "curl https://API.example.com/v1 && wget http://b.test/x", input: { domain: "c.example.org" } }).sort())
      .toEqual(["api.example.com", "b.test", "c.example.org"]);
  });

  it("leaves the rules to the owner and admins", () => {
    for (const [method, path] of [["GET", "/api/team-rules"], ["POST", "/api/team-rules"], ["POST", "/api/team-rules/what-if"], ["PUT", "/api/team-rules/rabcdefg"], ["DELETE", "/api/team-rules/rabcdefg"]] as const) {
      expect(requiredScope(method, path, { sharedComputers: true })).toBe("admin");
    }
  });
});
