import { describe, expect, it, vi } from "vitest";
import { isSecretRef, resolveSecretRefs, type SecretRunners } from "./secret-refs.ts";

const runners = (over: Partial<SecretRunners> = {}): SecretRunners => ({
  run: vi.fn(async () => { throw new Error("unexpected"); }),
  fetch: vi.fn(async () => { throw new Error("unexpected"); }) as never,
  env: () => undefined,
  ...over,
});

describe("secret references in an instance's environment", () => {
  it("leaves plain values alone and touches nothing", async () => {
    const r = runners();
    expect(await resolveSecretRefs({ A: "plain", B: "https://example.com" }, r)).toEqual({ A: "plain", B: "https://example.com" });
    expect(r.run).not.toHaveBeenCalled();
    expect(isSecretRef("op://v/i/f")).toBe(true);
    expect(isSecretRef("opx://v")).toBe(false);
  });

  it("reads 1Password with `op read`, without a shell", async () => {
    const run = vi.fn(async () => "sk-from-1password\n");
    expect(await resolveSecretRefs({ KEY: "op://Work/OpenAI/credential" }, runners({ run }))).toEqual({ KEY: "sk-from-1password" });
    expect(run).toHaveBeenCalledWith("op", ["read", "--no-newline", "op://Work/OpenAI/credential"]);
  });

  it("reads AWS Secrets Manager, whole or one JSON field", async () => {
    const run = vi.fn(async () => "{\"api_key\":\"sk-aws\",\"other\":\"x\"}\n");
    expect(await resolveSecretRefs({ KEY: "aws-sm://prod/agents#api_key", RAW: "aws-sm://prod/agents" }, runners({ run }))).toEqual({
      KEY: "sk-aws", RAW: "{\"api_key\":\"sk-aws\",\"other\":\"x\"}",
    });
    expect(run).toHaveBeenCalledWith("aws", ["secretsmanager", "get-secret-value", "--secret-id", "prod/agents", "--query", "SecretString", "--output", "text"]);
    await expect(resolveSecretRefs({ KEY: "aws-sm://prod/agents#missing" }, runners({ run }))).rejects.toThrow("KEY could not be read from aws-sm://prod/agents: the secret has no text field \"missing\"");
  });

  it("reads a Vault KV v2 field over HTTPS with the server's token", async () => {
    const fetcher = vi.fn(async () => Response.json({ data: { data: { api_key: "sk-vault" } } }));
    const env = (name: string) => ({ VAULT_ADDR: "https://vault.example.com/", VAULT_TOKEN: "fixture-token" } as Record<string, string>)[name];
    expect(await resolveSecretRefs({ KEY: "vault://secret/agents/openai#api_key" }, runners({ fetch: fetcher as never, env }))).toEqual({ KEY: "sk-vault" });
    expect(fetcher).toHaveBeenCalledWith("https://vault.example.com/v1/secret/data/agents/openai", expect.objectContaining({ headers: { "x-vault-token": "fixture-token" }, redirect: "error" }));
  });

  it("refuses Vault without its settings or over plain HTTP, naming the reference and never a value", async () => {
    await expect(resolveSecretRefs({ KEY: "vault://secret/a#k" }, runners())).rejects.toThrow("set VAULT_ADDR and VAULT_TOKEN");
    const env = (name: string) => ({ VAULT_ADDR: "http://vault.example.com", VAULT_TOKEN: "t" } as Record<string, string>)[name];
    await expect(resolveSecretRefs({ KEY: "vault://secret/a#k" }, runners({ env }))).rejects.toThrow("HTTPS");
    const fetcher = vi.fn(async () => new Response("denied: sk-leak", { status: 403 }));
    const ok = (name: string) => ({ VAULT_ADDR: "https://v.example.com", VAULT_TOKEN: "t" } as Record<string, string>)[name];
    const error = await resolveSecretRefs({ KEY: "vault://secret/a#k" }, runners({ fetch: fetcher as never, env: ok })).catch((e: Error) => e.message);
    expect(error).toBe("KEY could not be read from vault://secret/a: Vault answered HTTP 403");
  });

  it("says when a CLI is missing or fails, without its output", async () => {
    const run = vi.fn(async () => { throw new Error("op is not installed"); });
    await expect(resolveSecretRefs({ KEY: "op://v/i/f" }, runners({ run }))).rejects.toThrow("KEY could not be read from op://v/i/f: op is not installed");
  });
});
