import { getActiveResourcesInfo } from "node:process";

const WORK = /^(ProcessWrap|PipeWrap|FSReq|GetAddrInfo)/;
const pending = () => getActiveResourcesInfo().filter(name => WORK.test(name)).length;
const atRest = pending();

/** Resolves when the work that was started is over: no process or file read is left, and what they lead to has run. */
export async function settle() {
  for (let quiet = 0; quiet < 3;) {
    await new Promise(r => setImmediate(r));
    quiet = pending() > atRest ? 0 : quiet + 1;
  }
}
