import test from "node:test";
import assert from "node:assert/strict";
import { publicationQueue } from "../publication.ts";

test("canceling a waiter leaves the next publisher behind the owner, other repositories are independent", async () => {
  const acquire = publicationQueue();
  const live = new AbortController().signal;
  const release = await acquire("org/repo", "S-1", live);
  const stop = new AbortController();
  const second = acquire("org/repo", "S-1", stop.signal);
  let entered = false;
  const third = acquire("Org/Repo", "S-1", live).then(unlock => { entered = true; unlock(); });
  stop.abort();
  await assert.rejects(second, /abort/i);
  (await acquire("org/second", "S-1", live))();
  assert.equal(entered, false);
  release();
  await third;
  assert.equal(entered, true);
});
