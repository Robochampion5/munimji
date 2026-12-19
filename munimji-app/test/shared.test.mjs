import test from "node:test";
import assert from "node:assert/strict";
import { fmtMoney, toMinor } from "../src/money.mjs";
import { addDays, daysBetween, localParts, zonedToUtc } from "../src/tz.mjs";
import { resolveCustomer } from "../src/people.mjs";

test("money", () => { assert.equal(toMinor(500.1), 50010); assert.equal(fmtMoney(50000, "INR"), "₹500"); assert.equal(fmtMoney(6050, "USD"), "$60.50"); });
test("tz", () => {
  assert.deepEqual(localParts(new Date("2026-12-20T20:00:00Z"), "Asia/Kolkata"), { date: "2026-12-21", hour: 1, minute: 30, weekday: 1 });
  assert.equal(zonedToUtc("2026-12-21", 9, 0, "Asia/Kolkata").toISOString(), "2026-12-21T03:30:00.000Z");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01"); assert.equal(daysBetween("2026-12-01", "2026-12-20"), 19);
});
test("people", () => {
  const cs = [{ id: "c1", shopId: "s", name: "Rahul Sharma", phone: "1" }, { id: "c2", shopId: "s", name: "Rahul Verma", phone: "2" }, { id: "c3", shopId: "s", name: "Priya Shah", phone: "3" }, { id: "c4", shopId: "t", name: "Priya Shah", phone: "4" }];
  assert.equal(resolveCustomer(cs, "s", "rahul").ambiguous.length, 2);
  assert.equal(resolveCustomer(cs, "s", "Rahul Verma").customer.id, "c2");
  assert.equal(resolveCustomer(cs, "s", "priya").customer.id, "c3");
  assert.ok(resolveCustomer(cs, "s", "zed").none);
});
