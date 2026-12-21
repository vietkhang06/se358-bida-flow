import { test } from "node:test";
import assert from "node:assert/strict";
import { toThousands, toVnd } from "../lib/money-input.ts";

test("money fields use thousands with exact VND precision", () => {
  for (const [text, expected] of [["30", 30000], ["30,5", 30500], ["2.9", 2900], ["0,001", 1], ["0", 0]]) {
    assert.equal(toVnd(text), expected);
  }
  for (const vnd of [0, 1, 50, 999, 1000, 13005, 30500, 100000, 123456789]) {
    assert.equal(toVnd(toThousands(vnd)), vnd);
  }
  assert.equal(toThousands(30000), "30");
  assert.equal(toThousands(null), "");
});

test("invalid amounts never become an implicit full-balance payment", () => {
  for (const text of ["", "-1", "1e3", "0.0001", "2,5,1", "9007199254740992"]) {
    assert.ok(Number.isNaN(toVnd(text)));
  }
});
