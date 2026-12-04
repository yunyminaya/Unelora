// Company sign-in providers an admin adds while the server runs: OpenID Connect or SAML, each for the email domains it
// vouches for. A person types their work email and is sent to their company's provider.
// Security: a provider may only let in addresses at its own domains, so one company's provider can never vouch for
// another's people, or for the owner. Who gets in, and as what, is still the sign-in allow-list's call. SAML responses
// must be signed by the certificate the admin pasted, answer a request this server made for this browser, and be meant
// for this server. Client secrets stay in company-providers.json (mode 600) and are never listed.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { InMemoryCacheProvider, SAML, ValidateInResponseTo, type Profile } from "@node-saml/node-saml";
import { z } from "zod";

import { allowedScopes, type SignInAllowList } from "./account-signin.ts";
import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";
import { createOidcSignIn, type OidcResult, type OidcSignIn } from "./oidc-sign-in.ts";
import { parseJson } from "./schema.ts";

export const COMPANY_PROVIDERS_MAX = 50;
const DOMAIN = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const SAML_PENDING_MS = 10 * 60_000;

const httpsUrl = z.string().trim().max(2_000).refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}, "give an https address");
const certificate = z.string().trim().min(64, "paste the provider's signing certificate").max(20_000)
  .transform((value) => value.replace(/-----(BEGIN|END) CERTIFICATE-----/g, "").replace(/\s+/g, ""))
  .refine((value) => /^[A-Za-z0-9+/]+=*$/.test(value), "the certificate isn't readable: paste it as the provider shows it");

const common = {
  name: z.string().trim().min(1, "give the provider a name").max(40),
  domains: z.array(z.string().trim().toLowerCase().regex(DOMAIN, "give each domain like acme.com")).min(1, "name at least one email domain").max(50),
};
const inputSchema = z.discriminatedUnion("protocol", [
  z.object({ ...common, protocol: z.literal("oidc"), issuer: httpsUrl.transform((value) => value.replace(/\/+$/, "")), clientId: z.string().trim().min(1).max(500), clientSecret: z.string().trim().max(2_000).optional() }).strict(),
  z.object({ ...common, protocol: z.literal("saml"), entryPoint: httpsUrl, certificate }).strict(),
]);
const storedSchema = z.discriminatedUnion("protocol", [
  z.object({ ...common, id: z.string().regex(/^p[0-9a-z]{6,20}$/), updatedAt: z.number().int(), protocol: z.literal("oidc"), issuer: z.string(), clientId: z.string(), clientSecret: z.string().min(1) }).strict(),
  z.object({ ...common, id: z.string().regex(/^p[0-9a-z]{6,20}$/), updatedAt: z.number().int(), protocol: z.literal("saml"), entryPoint: z.string(), certificate: z.string() }).strict(),
]);
const fileSchema = z.object({ version: z.literal(1), providers: z.array(storedSchema).max(COMPANY_PROVIDERS_MAX) });

export type CompanyProvider = z.output<typeof storedSchema>;
export type CompanyProviderView = { id: string; name: string; protocol: "oidc" | "saml"; domains: string[]; issuer?: string; clientId?: string; entryPoint?: string; spEntityId?: string; acsUrl?: string };

export class CompanyProviderError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const ONE_ADDRESS = /^[^@\s]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const domainOf = (email: string) => {
  const address = email.trim().toLowerCase();
  return ONE_ADDRESS.test(address) ? address.slice(address.indexOf("@") + 1) : "";
};
const sameText = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** The address a SAML profile vouches for: the email attribute, or a NameID in email format. */
export function samlEmail(profile: Pick<Profile, "nameID" | "nameIDFormat"> & Record<string, unknown>): string | null {
  for (const key of ["email", "mail", "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress", "urn:oid:0.9.2342.19200300.100.1.3"]) {
    const value = profile[key];
    if (typeof value === "string" && ONE_ADDRESS.test(value.trim().toLowerCase())) return value.trim().toLowerCase();
  }
  const nameID = profile.nameID?.trim().toLowerCase() ?? "";
  return profile.nameIDFormat?.endsWith(":emailAddress") && ONE_ADDRESS.test(nameID) ? nameID : null;
}

export class CompanyProviders {
  readonly #file: string;
  readonly #allow: () => SignInAllowList;
  readonly #now: () => number;
  readonly #fetch: typeof fetch | undefined;
  #providers: CompanyProvider[] = [];
  #unreadable = false;
  readonly #oidc = new Map<string, { at: number; client: OidcSignIn }>();
  readonly #samlCache = new InMemoryCacheProvider({ keyExpirationPeriodMs: SAML_PENDING_MS });

  constructor(options: { allow: () => SignInAllowList; file?: string; now?: () => number; fetchImpl?: typeof fetch }) {
    this.#file = options.file ?? join(DATA_DIR, "company-providers.json");
    this.#allow = options.allow;
    this.#now = options.now ?? Date.now;
    this.#fetch = options.fetchImpl;
    try {
      const parsed = fileSchema.safeParse(parseJson(readFileSync(this.#file, "utf8")));
      if (!parsed.success) throw parsed.error;
      this.#providers = parsed.data.providers;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.#unreadable = true;
        console.error(`company sign-in: ignoring unreadable ${this.#file}`);
      }
    }
  }

  get size(): number {
    return this.#providers.length;
  }

  view(base: string | null): CompanyProviderView[] {
    return this.#providers.map((one) => one.protocol === "oidc"
      ? { id: one.id, name: one.name, protocol: one.protocol, domains: [...one.domains], issuer: one.issuer, clientId: one.clientId }
      : { id: one.id, name: one.name, protocol: one.protocol, domains: [...one.domains], entryPoint: one.entryPoint, ...(base ? { spEntityId: this.spEntityId(base, one.id), acsUrl: this.acsUrl(base, one.id) } : {}) });
  }

  byId(id: string): CompanyProvider | undefined {
    return this.#providers.find((one) => one.id === id);
  }

  /** The provider for this work email, or undefined. */
  forEmail(email: string): CompanyProvider | undefined {
    const domain = domainOf(email);
    return domain ? this.#providers.find((one) => one.domains.includes(domain)) : undefined;
  }

  #save(): void {
    if (this.#unreadable) throw new CompanyProviderError("company-providers.json could not be read. Repair or remove it and restart Unelora first.", 503);
    mkdirSync(dirname(this.#file), { recursive: true });
    writeFileAtomic(this.#file, JSON.stringify({ version: 1, providers: this.#providers }, null, 2), { mode: 0o600 });
  }

  #parse(input: unknown, keep?: CompanyProvider): CompanyProvider {
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) throw new CompanyProviderError(parsed.error.issues[0]?.message ?? "invalid provider");
    const id = keep?.id ?? `p${this.#now().toString(36)}${randomBytes(3).toString("hex")}`;
    for (const domain of parsed.data.domains) {
      const owner = this.#providers.find((one) => one.id !== id && one.domains.includes(domain));
      if (owner) throw new CompanyProviderError(`${domain} already signs in through ${owner.name}`, 409);
    }
    if (parsed.data.protocol === "oidc") {
      const clientSecret = parsed.data.clientSecret || (keep?.protocol === "oidc" ? keep.clientSecret : "");
      if (!clientSecret) throw new CompanyProviderError("paste the client secret");
      return { ...parsed.data, clientSecret, id, updatedAt: this.#now() };
    }
    return { ...parsed.data, id, updatedAt: this.#now() };
  }

  add(input: unknown): CompanyProvider {
    if (this.#providers.length >= COMPANY_PROVIDERS_MAX) throw new CompanyProviderError(`at most ${COMPANY_PROVIDERS_MAX} company providers`);
    const provider = this.#parse(input);
    this.#providers = [...this.#providers, provider];
    this.#save();
    return provider;
  }

  update(id: string, input: unknown): CompanyProvider | null {
    const at = this.#providers.findIndex((one) => one.id === id);
    if (at === -1) return null;
    const provider = this.#parse(input, this.#providers[at]);
    this.#providers = this.#providers.with(at, provider);
    this.#oidc.delete(id);
    this.#save();
    return provider;
  }

  remove(id: string): boolean {
    if (!this.byId(id)) return false;
    this.#providers = this.#providers.filter((one) => one.id !== id);
    this.#oidc.delete(id);
    this.#save();
    return true;
  }

  /** A provider's OpenID Connect client, which lets in only its own domains. */
  oidc(id: string): OidcSignIn | null {
    const provider = this.byId(id);
    if (provider?.protocol !== "oidc") return null;
    const cached = this.#oidc.get(id);
    if (cached?.at === provider.updatedAt) return cached.client;
    const client = createOidcSignIn({
      settings: { issuer: provider.issuer, clientId: provider.clientId, clientSecret: provider.clientSecret, name: provider.name },
      allow: this.#allow, fetchImpl: this.#fetch, now: this.#now, domains: provider.domains,
    });
    this.#oidc.set(id, { at: provider.updatedAt, client });
    return client;
  }

  spEntityId(base: string, id: string): string {
    return `${base.replace(/\/+$/, "")}/api/auth/saml/metadata/${id}`;
  }

  acsUrl(base: string, id: string): string {
    return `${base.replace(/\/+$/, "")}/api/auth/saml/acs/${id}`;
  }

  #saml(provider: Extract<CompanyProvider, { protocol: "saml" }>, base: string): SAML {
    return new SAML({
      entryPoint: provider.entryPoint,
      idpCert: provider.certificate,
      issuer: this.spEntityId(base, provider.id),
      audience: this.spEntityId(base, provider.id),
      callbackUrl: this.acsUrl(base, provider.id),
      wantAssertionsSigned: true,
      wantAuthnResponseSigned: false,
      validateInResponseTo: ValidateInResponseTo.always,
      requestIdExpirationPeriodMs: SAML_PENDING_MS,
      cacheProvider: this.#samlCache,
      acceptedClockSkewMs: 120_000,
      disableRequestedAuthnContext: true,
      identifierFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
    });
  }

  samlMetadata(id: string, base: string): string | null {
    const provider = this.byId(id);
    return provider?.protocol === "saml" ? this.#saml(provider, base).generateServiceProviderMetadata(null) : null;
  }

  /** The provider's sign-in address, and the value this browser must bring back. */
  async samlStart(id: string, base: string): Promise<{ url: string; browser: string }> {
    const provider = this.byId(id);
    if (provider?.protocol !== "saml") throw new CompanyProviderError("no such SAML provider", 404);
    const browser = randomBytes(24).toString("base64url");
    return { url: await this.#saml(provider, base).getAuthorizeUrlAsync(browser, undefined, {}), browser };
  }

  async samlFinish(id: string, base: string, input: { response: string; relayState: string; browser: string }): Promise<OidcResult> {
    const provider = this.byId(id);
    if (provider?.protocol !== "saml") return { ok: false, status: 404, error: "no such SAML provider" };
    if (!input.browser || !sameText(input.relayState, input.browser)) return { ok: false, status: 401, error: "this answer was not started in this browser" };
    let profile: Profile | null;
    try {
      ({ profile } = await this.#saml(provider, base).validatePostResponseAsync({ SAMLResponse: input.response }));
    } catch (error) {
      return { ok: false, status: 401, error: `the provider's answer was refused: ${(error instanceof Error ? error.message : "invalid").slice(0, 120)}` };
    }
    if (!profile) return { ok: false, status: 401, error: "the provider sent no one" };
    const email = samlEmail(profile as Profile & Record<string, unknown>);
    if (!email) return { ok: false, status: 403, error: "the provider did not say which email this is" };
    if (!provider.domains.includes(domainOf(email))) return { ok: false, status: 403, error: `${provider.name} can't vouch for ${domainOf(email)} addresses` };
    const scopes = allowedScopes(email, this.#allow());
    if (!scopes) return { ok: false, status: 403, error: `${email} is not on this server's sign-in list` };
    const subject = `${profile.issuer ?? provider.entryPoint}\n${profile.nameID}`;
    return { ok: true, email, userId: `saml:${createHash("sha256").update(subject).digest("hex").slice(0, 32)}`, scopes };
  }
}
