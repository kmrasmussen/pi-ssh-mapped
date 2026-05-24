import assert from "node:assert/strict";
import { spawn } from "node:child_process";

import { buildRemoteBashScript } from "../extensions/remote-bash-wrapper.ts";

const remote = process.env.PI_SSH_MAPPED_TEST_REMOTE;
const port = Number.parseInt(process.env.PI_SSH_MAPPED_TEST_PORT ?? "22", 10);
const cwd = process.env.PI_SSH_MAPPED_TEST_CWD ?? "/tmp";

if (!remote) {
  console.error("PI_SSH_MAPPED_TEST_REMOTE is required, for example root@10.0.0.16");
  process.exit(2);
}

async function runRemote(script) {
  const child = spawn("ssh", [
    "-o", "StrictHostKeyChecking=no",
    "-o", "UserKnownHostsFile=/dev/null",
    "-o", "LogLevel=ERROR",
    "-p", String(port),
    remote,
    "bash --noprofile --norc -s",
  ], { stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf-8"); });
  child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf-8"); });
  child.stdin.end(script);
  const code = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  return { code, stdout, stderr };
}

async function runRemoteWithDeadline(script, deadlineMs) {
  return await Promise.race([
    runRemote(script),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`remote wrapper did not exit within ${deadlineMs}ms`)), deadlineMs)),
  ]);
}

const first = await runRemote(buildRemoteBashScript(
  [
    "printf 'stdout-ok\\n'",
    "printf 'stderr-ok\\n' >&2",
    "test -t 1; printf 'tty=%s\\n' \"$?\"",
    "if read -r _ignored; then printf 'stdin-open\\n'; else printf 'stdin-closed\\n'; fi",
  ].join("\n"),
  cwd,
  0,
));
assert.equal(first.code, 0, first.stderr);
assert.match(first.stdout, /stdout-ok/);
assert.match(first.stdout, /tty=1/);
assert.match(first.stdout, /stdin-closed/);
assert.match(first.stderr, /stderr-ok/);

const quickWithWatcher = await runRemoteWithDeadline(buildRemoteBashScript("printf 'quick-ok\\n'", cwd, 300), 2_000);
assert.equal(quickWithWatcher.code, 0, quickWithWatcher.stderr);
assert.match(quickWithWatcher.stdout, /quick-ok/);

const timed = await runRemote(buildRemoteBashScript("while true; do sleep 1; done", cwd, 1));
assert.equal(timed.code, 124, timed.stderr);

const after = await runRemote(buildRemoteBashScript("printf 'after-timeout-ok\\n'", cwd, 0));
assert.equal(after.code, 0, after.stderr);
assert.match(after.stdout, /after-timeout-ok/);

console.log("ok - real SSH bash timeout leaves the next command clean");
