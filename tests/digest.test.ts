// Kemi's weekly digest: the numbers, the schedule, and no buyer data.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { digestDue, digestEmail, summarise, type DigestStall } from "@/lib/digest";

const s = (over: Partial<DigestStall> = {}): DigestStall => ({
  amount: 399900, currency: "NGN", status: "diagnosed", resolved_at: null, reason: "FORGOT", action: null, ...over,
});
const live = (executed_at = "2026-12-15T10:00:00Z") => ({ mode: "live" as const, status: "succeeded", executed_at });

describe("weekly digest: numbers", () => {
  it("separates paid after Kemi's message from paid on their own", () => {
    const f = summarise([
      s({ action: live(), status: "resolved", resolved_at: "2026-12-15T15:00:00Z" }),
      s({ action: live(), status: "resolved", resolved_at: "2026-12-19T15:00:00Z" }),
      s({ status: "resolved", resolved_at: "2026-12-15T15:00:00Z" }),
      s({ action: { mode: "dry_run", status: "skipped", executed_at: "2026-12-15T10:00:00Z" }, status: "resolved", resolved_at: "2026-12-15T12:00:00Z" }),
    ]);
    assert.equal(f.paidAfterKemi, 1);
    assert.equal(f.paidAfterKemiAmount, 399900);
    assert.equal(f.paidOnTheirOwn, 3);
    assert.equal(f.messaged, 2);
    assert.equal(f.wouldHaveMessaged, 1);
  });
  it("counts still unpaid, failures and the not-reached", () => {
    const f = summarise([
      s({ amount: 1599900, reason: "CARD_FAILING" }),
      s({ action: { mode: "live", status: "failed", executed_at: null }, reason: "CARD_FAILING" }),
      s({ action: live() }),
    ]);
    assert.equal(f.unfinished, 3);
    assert.equal(f.stillOpen, 3);
    assert.equal(f.stillOpenAmount, 1599900 + 399900 * 2);
    assert.equal(f.sendFailed, 1);
    assert.equal(f.notReached, 1);
    assert.deepEqual(f.reasons[0], ["CARD_FAILING", 2]);
  });
});

describe("weekly digest: email", () => {
  it("headlines money recovered, and carries no buyer", () => {
    const e = digestEmail({ display_name: "finalyear.ng" }, summarise([s({ action: live(), status: "resolved", resolved_at: "2026-12-15T11:00:00Z" }), s()]), "8 Dec to 14 Dec");
    assert.equal(e.subject, "finalyear.ng: Kemi recovered ₦3,999 this week");
    assert.match(e.text, /Unfinished payments: 2 \(₦7,998\)/);
    assert.match(e.text, /probably forgot/);
    assert.ok(!/@/.test(e.text));
  });
  it("says so plainly when there was nothing", () => {
    assert.equal(digestEmail({ display_name: "PassMate" }, summarise([]), "x").subject, "PassMate: no unfinished payments this week");
  });
});

describe("weekly digest: schedule", () => {
  it("is due on Monday from 8am in the product's timezone, for the week before", () => {
    const mon7 = digestDue(new Date("2026-12-21T06:30:00Z"), "Africa/Lagos"); // 7:30am Lagos
    assert.equal(mon7.due, false);
    const mon8 = digestDue(new Date("2026-12-21T07:05:00Z"), "Africa/Lagos"); // 8:05am Lagos
    assert.equal(mon8.due, true);
    assert.equal(mon8.weekStart, "2026-12-21");
    assert.equal(mon8.from.toISOString(), "2026-12-14T00:00:00.000Z");
    assert.equal(mon8.label, "14 Dec to 20 Dec");
    assert.equal(digestDue(new Date("2026-12-22T09:00:00Z"), "Africa/Lagos").due, false);
    assert.equal(digestDue(new Date("2026-12-22T09:00:00Z"), "Africa/Lagos").weekStart, "2026-12-21");
  });
});
