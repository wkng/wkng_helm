import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { balance, redeem, type Credit } from "./credits.ts";

type Account = { accountKey: string; email: string };
type Confirmation = { selected: Credit; attempt: string };
type Request = (method: string, params: object) => Promise<unknown>;

export async function check(request: Request, account: Account) {
  const login = await request("account/read", { refreshToken: false });
  const usage = await request("account/rateLimits/read", {});
  return balance(account, login, usage);
}

export async function confirm(request: Request, input: Account & Confirmation) {
  // Recheck identity and scope in the very same session that consumes the credit.
  return redeem(await check(request, input), input.selected, creditId =>
    request("account/rateLimitResetCredit/consume", { creditId, idempotencyKey: input.attempt }));
}

// One short-lived stdio session per interaction. Never start a thread, read
// credential files, run a shell or load the current project's configuration.
export async function withCodex<T>(signal: AbortSignal, run: (request: Request) => Promise<T>) {
  signal.throwIfAborted();
  const child = spawn("codex", ["app-server"], {
    cwd: homedir(), stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  const lines = createInterface({ input: child.stdout });
  const replies = lines[Symbol.asyncIterator]();
  child.on("error", () => lines.close());
  child.stdin.on("error", () => lines.close());
  let sequence = 0;
  const request: Request = async (method, params) => {
    const id = ++sequence;
    child.stdin.write(JSON.stringify({ method, params, id }) + "\n");
    for (;;) {
      const line = await replies.next();
      if (line.done) throw Error("Codex disconnected");
      const reply = JSON.parse(line.value);
      if (reply.id !== id || reply.method) continue;
      if (reply.error) throw Error("Codex request failed");
      return reply.result;
    }
  };
  try {
    await request("initialize", { clientInfo: { name: "wkng_pulse", title: "Token Bar", version: "0.1.2" } });
    child.stdin.write('{"method":"initialized"}\n');
    return await run(request);
  } finally {
    lines.close();
    child.stdin.end();
    child.kill();
  }
}
