// The act entrypoint answers its cron caller at once and runs in after(), so a
// crash is reported by email to the operator instead, at most once a day.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { reportActFailure } from "@/lib/act";
import type { Mailer, OutgoingEmail } from "@/lib/mailer";
import { runFailureEmail, scrubError } from "@/lib/run-failure";

const NOW = new Date("2026-12-17T18:00:06Z");
const ENV = { OPADA_OPERATOR_EMAIL: "ops@example.com" };

function fakes(opts: { claimed?: Set<string>; sendFails?: boolean } = {}) {
  const claimed = opts.claimed ?? new Set<string>();
  const sent: OutgoingEmail[] = [];
  const logs: string[] = [];
  const store = {
    async claimRunFailure(job: string, day: string) {
      const k = `${job}:${day}`;
      if (claimed.has(k)) return false;
      claimed.add(k);
      return true;
    },
    async releaseRunFailure(job: string, day: string) {
      claimed.delete(`${job}:${day}`);
    },
  };
  const mailer = (): Mailer => ({
    async send(e) {
      if (opts.sendFails) throw new Error("smtp down");
      sent.push(e);
      return { messageId: "m1" };
    },
  });
  return { store, mailer, sent, logs, claimed, log: (l: string) => logs.push(l) };
}

describe("act crash email", () => {
  it("emails the operator once a day", async () => {
    const f = fakes();
    const deps = { store: f.store, mailer: f.mailer, now: () => NOW, log: f.log, env: ENV };
    assert.equal(await reportActFailure(new Error("db timeout"), deps), "sent");
    assert.equal(await reportActFailure(new Error("db timeout"), deps), "already_sent_today");
    assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0].to, "ops@example.com");
    assert.equal(f.sent[0].subject, "Kemi's act run failed");
    assert.match(f.sent[0].text, /2026-12-17 18:00 UTC/);
  });

  it("does nothing but log without an operator address", async () => {
    const f = fakes();
    assert.equal(await reportActFailure(new Error("x"), { store: f.store, mailer: f.mailer, now: () => NOW, log: f.log, env: {} }), "no_operator_email");
    assert.equal(f.sent.length, 0);
    assert.equal(f.claimed.size, 0);
    assert.match(f.logs[0], /\[act\] run failed: Error: x/);
  });

  it("releases the claim when the send fails, and never throws", async () => {
    const f = fakes({ sendFails: true });
    assert.equal(await reportActFailure(new Error("x"), { store: f.store, mailer: f.mailer, now: () => NOW, log: f.log, env: ENV }), "not_sent");
    assert.equal(f.claimed.size, 0);
  });

  it("never throws when the claim itself fails", async () => {
    const f = fakes();
    const store = { async claimRunFailure(): Promise<boolean> { throw new Error("no table"); } };
    assert.equal(await reportActFailure(new Error("x"), { store, mailer: f.mailer, now: () => NOW, log: f.log, env: ENV }), "not_sent");
  });

  it("masks addresses and numbers in the error", () => {
    const text = scrubError(new Error("insert failed for buyer@mail.com, phone +234 803 123 4567"));
    assert.ok(!text.includes("buyer@mail.com"));
    assert.ok(!text.includes("803"));
    assert.match(text, /\[email\]/);
    const e = runFailureEmail("act", new Error("a@b.co broke"), NOW);
    assert.ok(!/a@b\.co/.test(e.text + e.html));
  });

  it("the act route answers at once and runs the stage after the response", () => {
    const src = readFileSync("src/app/api/cron/act/route.ts", "utf8");
    assert.match(src, /after\(async \(\) => \{[\s\S]*await runAct\(providersFor\)[\s\S]*reportActFailure\(err\)/);
    assert.match(src, /status: 202/);
  });
});
