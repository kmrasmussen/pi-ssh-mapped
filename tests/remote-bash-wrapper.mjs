import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildRemoteBashScript } from "../extensions/remote-bash-wrapper.ts";

async function runBashScript(script) {
  const child = spawn("bash", ["--noprofile", "--norc", "-s"], {
    stdio: ["pipe", "pipe", "pipe"],
  });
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

async function runBashScriptWithDeadline(script, deadlineMs) {
  return await Promise.race([
    runBashScript(script),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`wrapper did not exit within ${deadlineMs}ms`)), deadlineMs)),
  ]);
}

const cwd = await mkdtemp(join(tmpdir(), "pi-ssh-mapped-wrapper-"));
try {
  const script = buildRemoteBashScript(
    [
      "printf 'stdout-ok\\n'",
      "printf 'stderr-ok\\n' >&2",
      "test -t 1; printf 'tty=%s\\n' \"$?\"",
      "if read -r _ignored; then printf 'stdin-open\\n'; else printf 'stdin-closed\\n'; fi",
    ].join("\n"),
    cwd,
    0,
  );

  assert.match(script, /setsid bash --noprofile --norc/);
  assert.match(script, /<\/dev\/null/);
  assert.doesNotMatch(script, /__PI_SSH_BEG_/);
  assert.doesNotMatch(script, /__PI_SSH_DONE_/);

  const ok = await runBashScript(script);
  assert.equal(ok.code, 0, ok.stderr);
  assert.match(ok.stdout, /stdout-ok/);
  assert.match(ok.stdout, /tty=1/);
  assert.match(ok.stdout, /stdin-closed/);
  assert.match(ok.stderr, /stderr-ok/);

  const quickWithWatcher = await runBashScriptWithDeadline(buildRemoteBashScript("printf 'quick-ok\\n'", cwd, 300), 2_000);
  assert.equal(quickWithWatcher.code, 0, quickWithWatcher.stderr);
  assert.match(quickWithWatcher.stdout, /quick-ok/);

  const timeout = await runBashScript(buildRemoteBashScript("while true; do sleep 1; done", cwd, 1));
  assert.equal(timeout.code, 124);
} finally {
  await rm(cwd, { recursive: true, force: true });
}

console.log("ok - remote bash wrapper matches local pi process shape");
