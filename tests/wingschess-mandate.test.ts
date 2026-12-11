// supabase/mandates/wingschess.sql is run by hand, never by tooling. These
// checks keep it what Okunola signed up for: dry-run only, Standing retry
// emails only, no discount, and nothing a buyer sees says "Opada".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

const sql = readFileSync(join("supabase", "mandates", "wingschess.sql"), "utf8");
const code = sql
  .split("\n")
  .filter((l) => !l.trim().startsWith("--"))
  .join("\n");
const block = (start: string) => {
  const i = code.indexOf(start);
  assert.ok(i >= 0, `missing: ${start}`);
  return code.slice(i, code.indexOf(";", i));
};

describe("Wings Chess Mandate", () => {
  const rules = block("insert into public.mandate_rules");
  const rows = rules.split("\n").filter((l) => l.trim().startsWith("('wingschess'"));

  it("has rules, each for the wingschess merchant", () => {
    assert.ok(rows.length >= 1);
  });
  it("every rule starts in dry-run (live_approved_at null)", () => {
    for (const r of rows) assert.match(r, /,\s*null\)[,]?\s*$/, r);
    assert.doesNotMatch(code, /now\(\)/);
  });
  it("Standing retry emails only: no transfer remedy, no discount", () => {
    for (const r of rows) {
      assert.match(r, /'email_retry_link'/, r);
      assert.match(r, /'standing'/, r);
    }
    assert.doesNotMatch(code, /discount|coupon|promo/i);
  });
  it("nothing a buyer sees says Opada", () => {
    assert.doesNotMatch(block("insert into public.merchant_profile"), /opada/i);
  });
  it("acts on Checkout Sessions only, and sets every branding field", () => {
    const profile = block("insert into public.merchant_profile");
    assert.match(profile, /'cs_'/);
    for (const col of ["mail_from", "unsubscribe_base_url", "retry_note"]) assert.match(profile, new RegExp(col));
    assert.match(profile, /'https:\/\/wingschess\.com'/);
  });
});
