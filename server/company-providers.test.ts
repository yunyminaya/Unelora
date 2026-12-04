import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CompanyProviders, samlEmail } from "./company-providers.ts";
import { requiredScope } from "./request-auth.ts";

const { SignedXml } = createRequire(createRequire(import.meta.url).resolve("@node-saml/node-saml"))("xml-crypto") as {
  SignedXml: new (options: Record<string, unknown>) => { addReference(ref: Record<string, unknown>): void; computeSignature(xml: string, options?: Record<string, unknown>): void; getSignedXml(): string };
};

const BASE = "https://unelora.acme.test";
let folder = "";
let key = "";
let cert = "";
let otherCert = "";

function makeCert(dir: string, name: string): { key: string; cert: string } {
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, `${name}.key`), "-out", join(dir, `${name}.pem`), "-days", "2", "-subj", `/CN=${name}`], { stdio: "ignore" });
  return { key: readFileSync(join(dir, `${name}.key`), "utf8"), cert: readFileSync(join(dir, `${name}.pem`), "utf8") };
}

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "company-providers-"));
  ({ key, cert } = makeCert(folder, "idp"));
  otherCert = makeCert(folder, "other").cert;
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const allow = () => ({ admins: ["boss@acme.com"], members: ["@acme.com", "@otro.example"] });
let fileCount = 0;
const providers = () => new CompanyProviders({ allow, file: join(folder, `providers-${fileCount++}.json`) });

function requestIdOf(url: string): string {
  const xml = inflateRawSync(Buffer.from(new URL(url).searchParams.get("SAMLRequest")!, "base64")).toString("utf8");
  return /ID="([^"]+)"/.exec(xml)![1]!;
}

function response(input: { inResponseTo: string; email: string; audience: string; acs: string; signWith?: string; minutesAgo?: number }): string {
  const now = Date.now() - (input.minutesAgo ?? 0) * 60_000;
  const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString();
  const assertion = `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_a1" Version="2.0" IssueInstant="${iso(0)}">`
    + `<saml:Issuer>https://idp.acme.com</saml:Issuer>`
    + `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${input.email}</saml:NameID>`
    + `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData InResponseTo="${input.inResponseTo}" NotOnOrAfter="${iso(5 * 60_000)}" Recipient="${input.acs}"/></saml:SubjectConfirmation></saml:Subject>`
    + `<saml:Conditions NotBefore="${iso(-60_000)}" NotOnOrAfter="${iso(5 * 60_000)}"><saml:AudienceRestriction><saml:Audience>${input.audience}</saml:Audience></saml:AudienceRestriction></saml:Conditions>`
    + `<saml:AuthnStatement AuthnInstant="${iso(0)}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:Password</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>`
    + `</saml:Assertion>`;
  const signer = new SignedXml({ privateKey: input.signWith ?? key, signatureAlgorithm: "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256", canonicalizationAlgorithm: "http://www.w3.org/2001/10/xml-exc-c14n#" });
  signer.addReference({ xpath: "//*[local-name(.)='Assertion']", digestAlgorithm: "http://www.w3.org/2001/04/xmlenc#sha256", transforms: ["http://www.w3.org/2000/09/xmldsig#enveloped-signature", "http://www.w3.org/2001/10/xml-exc-c14n#"] });
  signer.computeSignature(assertion, { location: { reference: "//*[local-name(.)='Issuer']", action: "after" } });
  const xml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="_r1" Version="2.0" IssueInstant="${iso(0)}" Destination="${input.acs}" InResponseTo="${input.inResponseTo}">`
    + `<saml:Issuer xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">https://idp.acme.com</saml:Issuer>`
    + `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>${signer.getSignedXml()}</samlp:Response>`;
  return Buffer.from(xml).toString("base64");
}

async function samlWorld(email: string, options: { signWith?: string; certificate?: string; wrongAudience?: boolean; minutesAgo?: number } = {}) {
  const list = providers();
  const provider = list.add({ protocol: "saml", name: "Acme", domains: ["acme.com"], entryPoint: "https://idp.acme.com/sso", certificate: options.certificate ?? cert });
  const started = await list.samlStart(provider.id, BASE);
  const saml = response({ inResponseTo: requestIdOf(started.url), email, audience: options.wrongAudience ? "https://elsewhere.test" : list.spEntityId(BASE, provider.id), acs: list.acsUrl(BASE, provider.id), signWith: options.signWith, minutesAgo: options.minutesAgo });
  return { list, provider, started, saml };
}

describe("company providers", () => {
  it("lets in a person at the provider's domain whose answer is signed, fresh and for this server", async () => {
    const { list, provider, started, saml } = await samlWorld("boss@acme.com");
    const finished = await list.samlFinish(provider.id, BASE, { response: saml, relayState: started.browser, browser: started.browser });
    expect(finished).toMatchObject({ ok: true, email: "boss@acme.com", scopes: ["admin", "client"] });
    expect(await list.samlFinish(provider.id, BASE, { response: saml, relayState: started.browser, browser: started.browser })).toMatchObject({ ok: false, status: 401 });
  });

  it("refuses an answer signed by anyone else, meant for another server, or for another browser", async () => {
    const forged = await samlWorld("boss@acme.com", { signWith: readFileSync(join(folder, "other.key"), "utf8") });
    expect(await forged.list.samlFinish(forged.provider.id, BASE, { response: forged.saml, relayState: forged.started.browser, browser: forged.started.browser })).toMatchObject({ ok: false, status: 401 });
    const elsewhere = await samlWorld("boss@acme.com", { wrongAudience: true });
    expect(await elsewhere.list.samlFinish(elsewhere.provider.id, BASE, { response: elsewhere.saml, relayState: elsewhere.started.browser, browser: elsewhere.started.browser })).toMatchObject({ ok: false, status: 401 });
    const browser = await samlWorld("boss@acme.com");
    expect(await browser.list.samlFinish(browser.provider.id, BASE, { response: browser.saml, relayState: browser.started.browser, browser: "someone-else" })).toMatchObject({ ok: false, status: 401 });
    const wrongCert = await samlWorld("boss@acme.com", { certificate: otherCert });
    expect(await wrongCert.list.samlFinish(wrongCert.provider.id, BASE, { response: wrongCert.saml, relayState: wrongCert.started.browser, browser: wrongCert.started.browser })).toMatchObject({ ok: false, status: 401 });
  });

  it("never lets a provider vouch for another company's addresses, even ones on the sign-in list", async () => {
    const { list, provider, started, saml } = await samlWorld("someone@otro.example");
    expect(await list.samlFinish(provider.id, BASE, { response: saml, relayState: started.browser, browser: started.browser })).toMatchObject({ ok: false, status: 403, error: expect.stringContaining("otro.example") });
  });

  it("sends each work domain to its own provider and keeps one domain to one provider", () => {
    const list = providers();
    const okta = list.add({ protocol: "oidc", name: "Okta", domains: ["acme.com", "acme.io"], issuer: "https://acme.okta.com/", clientId: "abc", clientSecret: "s3cret" });
    list.add({ protocol: "saml", name: "Entra", domains: ["globex.com"], entryPoint: "https://login.example/saml", certificate: cert });
    expect(list.forEmail("ana@ACME.io")?.name).toBe("Okta");
    expect(list.forEmail("bo@globex.com")?.protocol).toBe("saml");
    expect(list.forEmail("x@other.com")).toBeUndefined();
    expect(list.forEmail("x@otro.example@acme.com")).toBeUndefined();
    expect(() => list.add({ protocol: "oidc", name: "Dup", domains: ["acme.com"], issuer: "https://x.test", clientId: "a", clientSecret: "b" })).toThrow(/already signs in through Okta/);
    expect(() => list.add({ protocol: "oidc", name: "Plain", domains: ["a.com"], issuer: "http://x.test", clientId: "a", clientSecret: "b" })).toThrow(/https/);
    expect(JSON.stringify(list.view(BASE))).not.toContain("s3cret");
    expect(list.update(okta.id, { protocol: "oidc", name: "Okta", domains: ["acme.com"], issuer: "https://acme.okta.com", clientId: "abc" })).toMatchObject({ clientSecret: "s3cret" });
    expect(list.oidc(okta.id)?.name).toBe("Okta");
    if (process.platform !== "win32") expect(statSync(join(folder, `providers-${fileCount - 1}.json`)).mode & 0o777).toBe(0o600);
  });

  it("reads the email a SAML profile vouches for", () => {
    expect(samlEmail({ nameID: "x", nameIDFormat: "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent", email: "Ana@Acme.com" })).toBe("ana@acme.com");
    expect(samlEmail({ nameID: "bo@acme.com", nameIDFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress" })).toBe("bo@acme.com");
    expect(samlEmail({ nameID: "1234", nameIDFormat: "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent" })).toBeNull();
    expect(samlEmail({ nameID: "x", nameIDFormat: "", email: "ana@acme.com@otro.example" })).toBeNull();
    expect(samlEmail({ nameID: "ana@acme.com@otro.example", nameIDFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress" })).toBeNull();
  });

  it("leaves the providers to the owner and admins", () => {
    for (const [method, path] of [["GET", "/api/company-providers"], ["POST", "/api/company-providers"], ["PUT", "/api/company-providers/pabcdefg"], ["DELETE", "/api/company-providers/pabcdefg"]] as const) {
      expect(requiredScope(method, path, { sharedComputers: true })).toBe("admin");
    }
  });
});
