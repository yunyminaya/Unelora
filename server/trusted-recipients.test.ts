import { expect, it } from "vitest";

import { trustedSendKey } from "./trusted-recipients.ts";

const mail = (args: Record<string, unknown>, extra = {}) => trustedSendKey([{ slug: "GMAIL_SEND_EMAIL", arguments: { subject: "Hi", body: "Hello", ...args }, ...extra }]);

it("names the tool, the account and every receiver, whatever their order or case", () => {
  expect(mail({ recipient_email: "Ana@Example.com", cc: ["b@x.com"] })).toBe("send:GMAIL_SEND_EMAIL → ana@example.com, b@x.com");
  expect(mail({ recipient_email: "b@x.com", cc: ["ana@example.com"] })).toBe("send:GMAIL_SEND_EMAIL → ana@example.com, b@x.com");
  expect(mail({ recipient_email: "a@x.com" }, { account: "work" })).not.toBe(mail({ recipient_email: "a@x.com" }));
  expect(mail({ recipient_email: "a@x.com", bcc: ["spy@x.com"] })).not.toBe(mail({ recipient_email: "a@x.com" }));
});

it("gives nothing when a receiver could be hidden", () => {
  expect(mail({})).toBeNull();
  expect(mail({ recipient_email: "a@x.com", attachment: { name: "x" } })).toBeNull();
  expect(mail({ recipient_email: "a@x.com", headers: { Bcc: "spy@x.com" } })).toBeNull();
  expect(mail({ recipient_email: "a@x.com, spy@x.com" })).toBeNull();
  expect(mail({ recipient_email: { email: "a@x.com" } })).toBeNull();
  expect(trustedSendKey([{ slug: "STRIPE_CREATE_REFUND", arguments: { to: "a" } }])).toBeNull();
  expect(trustedSendKey([{ slug: "constructor", arguments: { to: "a" } }])).toBeNull();
  const one = { slug: "GMAIL_SEND_EMAIL", arguments: { recipient_email: "a@x.com" } };
  expect(trustedSendKey([one, one])).toBeNull();
});
