// Per-merchant SMTP logins: a merchant whose mail is hosted elsewhere sends
// through its own server, and half a login is refused rather than silently
// falling back to a server that can't send as that domain.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MailerNotConfiguredError, merchantSmtpPrefix, smtpMailer } from "@/lib/mailer";

const DEFAULT = { OPADA_SMTP_HOST: "smtp.zoho.com", OPADA_SMTP_USER: "a@shopcart.ng", OPADA_SMTP_PASS: "x", OPADA_MAIL_FROM: "a@shopcart.ng" };
const email = { to: "s@example.com", fromName: "finalyear.ng", replyTo: "support@finalyear.ng", subject: "s", text: "t", html: "h" };

describe("per-merchant SMTP", () => {
  it("names the env vars from the merchant id", () => {
    assert.equal(merchantSmtpPrefix("finalyear"), "OPADA_SMTP_FINALYEAR");
    assert.equal(merchantSmtpPrefix("wings-chess"), "OPADA_SMTP_WINGS_CHESS");
  });
  it("refuses half a merchant login, before connecting anywhere", async () => {
    const m = smtpMailer({ ...DEFAULT, OPADA_SMTP_FINALYEAR_HOST: "smtp.purelymail.com" });
    await assert.rejects(m.send({ ...email, merchantId: "finalyear" }), MailerNotConfiguredError);
  });
  it("the error names the variables, never a password", async () => {
    const m = smtpMailer({ ...DEFAULT, OPADA_SMTP_FINALYEAR_USER: "support@finalyear.ng", OPADA_SMTP_FINALYEAR_PASS: "hunter2secret" });
    await assert.rejects(m.send({ ...email, merchantId: "finalyear" }), (e: Error) => !e.message.includes("hunter2secret") && /OPADA_SMTP_FINALYEAR/.test(e.message));
  });
});

describe("platform sending (migration 0025)", () => {
  it("refuses when Paywaken's own login isn't set up, never falling back to another server", async () => {
    const m = smtpMailer(DEFAULT);
    await assert.rejects(m.send({ ...email, merchantId: "finalyear", via: "platform" }), MailerNotConfiguredError);
    const half = smtpMailer({ ...DEFAULT, OPADA_SMTP_PLATFORM_HOST: "smtp.resend.com", OPADA_SMTP_PLATFORM_USER: "resend", OPADA_SMTP_PLATFORM_PASS: "x" });
    await assert.rejects(half.send({ ...email, merchantId: "finalyear", via: "platform" }), /OPADA_MAIL_FROM_PLATFORM/);
  });
});
