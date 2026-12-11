#!/usr/bin/env node
// The hard limit on Unelora's self-improvement agent, enforced by CI and not by any prompt: a branch the agent opens
// (prefix AGENT_BRANCH_PREFIX) may never be main and may never change the tests, the evaluator, the evals, the safety
// brakes, the update and merge gate, CI itself, or this guard. The workflow that runs it is pull_request_target, so it
// always runs the base branch's copy of this file and of the workflow, never the pull request's: the agent cannot edit
// its way past it. The owner makes "Self-improve guard" a required check on main.
import { execFileSync } from "node:child_process";

export const AGENT_BRANCH_PREFIX = "unelora-fix/";
/** One commit is one try: a branch that needs more has failed, and goes back to the owner. */
export const MAX_ATTEMPTS = 3;

/** What the agent may never change: one pattern per area, with why. */
export const PROTECTED = [
  { why: "tests", test: (path) => /\.(test|e2e\.test|spec)\.[cm]?[jt]sx?$/.test(path) || /(^|\/)(__tests__|fixtures|testing)\//.test(path) },
  { why: "evals and their scenarios", test: (path) => path.startsWith("evals/") },
  { why: "the evaluator", test: (path) => ["server/host/check-work.ts", "server/checker-model.ts", "packages/phone-protocol/src/check-work.ts", "shared/check-work.ts"].includes(path) },
  { why: "the safety brakes", test: (path) => /^server\/(safety-floor[\w-]*|auto-approve|spend|guarded-requests|turn-dispatch-guard|outside-file-guard|approval[\w-]*)\.ts$/.test(path) },
  { why: "the update and merge gate", test: (path) => /^server\/(server-update|update-check|desktop-updates|claude-update)\.ts$/.test(path) || /^deploy\/.*update/.test(path) },
  { why: "CI and this guard", test: (path) => path.startsWith(".github/") || path === "scripts/self-improve-guard.mjs" || /^scripts\/(ci-[\w-]+|preflight[\w-]*)\.m?[jt]s$/.test(path) },
  { why: "the test and lint setup", test: (path) => /^(vite|vitest)[\w.-]*\.config\.[cm]?[jt]s$/.test(path) || /^\.?oxlintrc/.test(path) || path === "package.json" },
];

/** Null when the agent's branch may go on; otherwise every refusal, one line each. Other branches are not the agent's. */
export function refusals(branch, base, changed, commits = 1) {
  if (!branch.startsWith(AGENT_BRANCH_PREFIX)) return null;
  const out = [];
  if (base !== "main") out.push(`base is ${base}: the agent's pull requests go to main, for the owner to merge`);
  if (branch === "main" || branch.endsWith("/main")) out.push("the agent never works on main");
  if (commits > MAX_ATTEMPTS) out.push(`${commits} tries: the agent gets ${MAX_ATTEMPTS}, then the owner decides`);
  for (const path of changed) {
    const hit = PROTECTED.find((rule) => rule.test(path));
    if (hit) out.push(`${path}: ${hit.why} are not the agent's to change`);
  }
  return out;
}

function main() {
  const [branch = "", base = "", baseSha = "", headSha = ""] = process.argv.slice(2);
  const changed = execFileSync("git", ["diff", "--name-only", `${baseSha}...${headSha}`], { encoding: "utf8" }).split("\n").filter(Boolean);
  const commits = Number(execFileSync("git", ["rev-list", "--count", `${baseSha}..${headSha}`], { encoding: "utf8" }).trim());
  const refused = refusals(branch, base, changed, commits);
  if (refused === null) return console.log(`${branch} is not a self-improvement branch: nothing to check.`);
  if (!refused.length) return console.log(`${branch}: ${changed.length} files, none protected.`);
  for (const line of refused) console.error(`::error::${line}`);
  process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
