import assert from "node:assert/strict";
import { test } from "node:test";
import { quoteFor } from "./selection.ts";

test("quoteFor heads the code with its path and line range", () => {
  assert.equal(quoteFor("a/b.ts", { first: 7, last: 3 }, "x\ny\n\n"), "a/b.ts:3-7\nx\ny");
  assert.equal(quoteFor("a/b.ts", { first: 4, last: 4 }, "x"), "a/b.ts:4\nx");
  assert.equal(quoteFor("a/b.ts", null, "x"), "a/b.ts\nx");
  assert.equal(quoteFor("a/b.ts", null, " \n "), null);
});
