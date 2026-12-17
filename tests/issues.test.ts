// "Kemi chases you": patterns across buyers, with thresholds high enough
// that an owner doesn't learn to ignore them.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { detectIssues, type IssueStall } from "@/lib/issues";

const NOW = new Date("2026-12-17T12:00:00Z");
const P = { display_name: "finalyear.ng" };
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const s = (over: Partial<IssueStall> = {}): IssueStall => ({
  stalled_at: hoursAgo(2), amount: 399900, currency: "NGN", reason: "FORGOT", failure: null, method: null, bank: null, ...over,
});
const many = (n: number, over: Partial<IssueStall>) => Array.from({ length: n }, () => s(over));
const signals = (stalls: IssueStall[], failed = 0) => detectIssues(P, { stalls, failedSendsLastDay: failed }, NOW).map((i) => i.signal);

describe("issue alerts", () => {
  it("Kemi's own emails failing", () => {
    assert.deepEqual(signals([], 2), ["send_failures"]);
    assert.deepEqual(signals([], 1), []);
  });
  it("a spike in declines, naming the bank when most come from one", () => {
    const issues = detectIssues(P, { stalls: many(4, { reason: "CARD_FAILING", bank: "Zenith Bank" }), failedSendsLastDay: 0 }, NOW);
    assert.deepEqual(issues.map((i) => i.signal), ["declines"]);
    assert.match(issues[0].email.text, /4 of 4 were cards from Zenith Bank/);
    assert.equal(issues[0].email.subject, "finalyear.ng: unusual number of card declines");
  });
  it("declines are read from the provider's text too", () => {
    assert.deepEqual(signals(many(3, { reason: "INSUFFICIENT_EVIDENCE", failure: "declined" })), ["declines"]);
  });
  it("no alert when declines are normal for this product, or too few", () => {
    const history = Array.from({ length: 28 }, (_, i) => s({ reason: "CARD_FAILING", stalled_at: hoursAgo(30 + i * 11) }));
    assert.deepEqual(signals([...many(4, { reason: "CARD_FAILING" }), ...history]), []);
    assert.deepEqual(signals(many(2, { reason: "CARD_FAILING" })), []);
  });
  it("bank transfers that never arrived", () => {
    assert.deepEqual(signals(many(3, { method: "ngn_bank_transfer" })), ["transfers"]);
  });
  it("a surge of unfinished payments, unless declines already explain it", () => {
    assert.deepEqual(signals(many(6, {})), ["surge"]);
    assert.deepEqual(signals(many(6, { reason: "CARD_FAILING" })), ["declines"]);
    assert.deepEqual(signals(many(5, {})), []);
  });
  it("only the last 24 hours count as recent", () => {
    assert.deepEqual(signals(many(6, { stalled_at: hoursAgo(30) })), []);
  });
  it("carries no buyer", () => {
    for (const i of detectIssues(P, { stalls: many(8, { reason: "CARD_FAILING", method: "ngn_bank_transfer" }), failedSendsLastDay: 3 }, NOW)) {
      assert.ok(!/@/.test(i.email.text));
    }
  });
});
