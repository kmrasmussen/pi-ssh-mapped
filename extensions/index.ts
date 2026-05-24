/**
 * ssh-mapped — Route pi's 4 core tools over SSH
 *
 * On the first tool call, establishes an SSH connection to the remote host.
 * After that, read/bash/edit/write operate on the remote filesystem as if
 * they were local. File paths are transparently mapped from local → remote.
 *
 * Usage:
 *   pi --ssh root@10.0.0.18 -e ./ssh-mapped-pkg
 *   pi --ssh root@10.0.0.18:/remote/path -e ./ssh-mapped-pkg
 *   pi --ssh root@10.0.0.18 --ssh-port 2222 -e ./ssh-mapped-pkg
 *
 * Or at runtime:
 *   /ssh root@10.0.0.18
 *   /ssh root@10.0.0.18:/remote/path
 *   /ssh off
 *
 * Debug: set PI_SSH_DEBUG=1 for verbose tracing.
 */

import { spawn } from "node:child_process";
import { homedir } from "node:os";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  createBashTool,
  createEditTool,
  createReadTool,
  createWriteTool,
  type BashOperations,
  type EditOperations,
  type ReadOperations,
  type WriteOperations,
} from "@earendil-works/pi-coding-agent";
import { buildRemoteBashScript } from "./remote-bash-wrapper.ts";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface SshConnection {
  remote: string;
  port: number;
  remoteCwd: string;
  remoteHome: string;
  localCwd: string;
  localHome: string;
}

interface RemoteTransport {
  dispose(): Promise<void>;
  exec(
    command: string,
    cwd: string,
    options: { onData: (data: Buffer) => void; signal?: AbortSignal; timeout?: number },
  ): Promise<{ exitCode: number | null }>;
  readFile(remotePath: string): Promise<Buffer>;
  ensureReadable(remotePath: string): Promise<void>;
  ensureReadableWritable(remotePath: string): Promise<void>;
  detectImageMimeType(remotePath: string): Promise<string | null>;
  mkdir(remoteDir: string): Promise<void>;
  writeFile(remotePath: string, content: Buffer): Promise<void>;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function shellQuote(v: string): string {
  return `'${v.replace(/'/g, `'"'"'`)}'`;
}

function mapLocalPathToRemote(path: string, conn: SshConnection): string {
  if (path === conn.localCwd) return conn.remoteCwd;
  if (path.startsWith(`${conn.localCwd}/`)) return `${conn.remoteCwd}${path.slice(conn.localCwd.length)}`;
  if (path === conn.localHome) return conn.remoteHome;
  if (path.startsWith(`${conn.localHome}/`)) return `${conn.remoteHome}${path.slice(conn.localHome.length)}`;
  return path;
}

function remoteDirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

const SSH_BASE_ARGS = [
  "-o", "StrictHostKeyChecking=no",
  "-o", "UserKnownHostsFile=/dev/null",
  "-o", "LogLevel=ERROR",
];

const DEFAULT_EXEC_TIMEOUT = 300;
const WRITE_MAX_BYTES = 256 * 1024;
const DEBUG = process.env.PI_SSH_DEBUG === "1";

function debug(...args: any[]) {
  if (DEBUG) console.log("[ssh-mapped:debug]", ...args);
}

// ---------------------------------------------------------------------------
// One-shot SSH
// ---------------------------------------------------------------------------

async function sshExec(
  remote: string, port: number, cmd: string,
  opts: { timeout?: number; stdin?: Buffer } = {},
): Promise<{ stdout: Buffer; stderr: Buffer; exitCode: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn("ssh", [...SSH_BASE_ARGS, "-p", String(port), remote, cmd], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    const to = opts.timeout && opts.timeout > 0
      ? setTimeout(() => { child.kill(); reject(new Error("SSH timed out")); }, opts.timeout * 1000)
      : undefined;

    child.stdout.on("data", (d: Buffer) => outChunks.push(d));
    child.stderr.on("data", (d: Buffer) => errChunks.push(d));
    child.on("error", (e) => { clearTimeout(to); reject(e); });
    child.on("close", (code) => {
      clearTimeout(to);
      resolve({ stdout: Buffer.concat(outChunks), stderr: Buffer.concat(errChunks), exitCode: code });
    });
    if (opts.stdin) child.stdin.write(opts.stdin);
    child.stdin.end();
  });
}

// ---------------------------------------------------------------------------
// Command queue (serializes one-shot and persistent operations)
// ---------------------------------------------------------------------------

class CommandQueue {
  private tail = Promise.resolve<void>(undefined);
  enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const r = this.tail.then(fn, fn);
    this.tail = r.then(() => undefined, () => undefined);
    return r;
  }
}

// ---------------------------------------------------------------------------
// One-shot remote bash
// ---------------------------------------------------------------------------

async function execRemoteBash(
  conn: SshConnection,
  command: string,
  cwd: string,
  opts: { onData: (d: Buffer) => void; signal?: AbortSignal; timeout?: number },
): Promise<{ exitCode: number | null }> {
  const remoteCwd = mapLocalPathToRemote(cwd, conn);
  const timeout = opts.timeout ?? DEFAULT_EXEC_TIMEOUT;
  const script = buildRemoteBashScript(command, remoteCwd, timeout);

  return new Promise((resolve, reject) => {
    const child = spawn("ssh", [
      ...SSH_BASE_ARGS,
      "-p", String(conn.port),
      conn.remote,
      "bash --noprofile --norc -s",
    ], { stdio: ["pipe", "pipe", "pipe"] });

    let settled = false;
    let timedOut = false;
    let aborted = false;
    let timeoutHandle: NodeJS.Timeout | undefined;

    const finishReject = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const cleanup = () => {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (opts.signal) opts.signal.removeEventListener("abort", onAbort);
    };
    const terminate = () => {
      if (!child.killed) child.kill();
    };
    const onAbort = () => {
      aborted = true;
      terminate();
    };

    child.stdout.on("data", opts.onData);
    child.stderr.on("data", opts.onData);
    child.on("error", (error) => {
      cleanup();
      finishReject(error);
    });
    child.on("close", (code) => {
      cleanup();
      if (settled) return;
      settled = true;
      if (aborted) {
        reject(new Error("aborted"));
      } else if (timedOut || (timeout > 0 && code === 124)) {
        reject(new Error(`timeout:${timeout}`));
      } else {
        resolve({ exitCode: code });
      }
    });

    if (timeout > 0) {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        terminate();
      }, (timeout + 5) * 1000);
    }
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener("abort", onAbort, { once: true });
    }

    child.stdin.end(script);
  });
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

class SshTransport implements RemoteTransport {
  private conn: SshConnection;
  private queue = new CommandQueue();

  constructor(c: SshConnection) { this.conn = c; }
  async dispose() {}

  exec(cmd: string, cwd: string, opts: { onData: (d: Buffer) => void; signal?: AbortSignal; timeout?: number }) {
    return this.queue.enqueue(() => execRemoteBash(this.conn, cmd, cwd, opts));
  }

  async readFile(path: string): Promise<Buffer> {
    return this.queue.enqueue(async () => {
      const result = await sshExec(this.conn.remote, this.conn.port, `cat -- ${shellQuote(path)}`, { timeout: DEFAULT_EXEC_TIMEOUT });
      if (result.exitCode !== 0) throw new Error(`read failed (exit ${result.exitCode})`);
      return result.stdout;
    });
  }

  async ensureReadable(path: string) { await this.run(`test -r ${shellQuote(path)}`); }
  async ensureReadableWritable(path: string) { await this.run(`test -r ${shellQuote(path)} && test -w ${shellQuote(path)}`); }

  async detectImageMimeType(path: string): Promise<string | null> {
    try {
      const buf = await this.run(`file --mime-type -b -- ${shellQuote(path)}`);
      const m = buf.toString("utf-8").trim();
      return ["image/jpeg", "image/png", "image/gif", "image/webp"].includes(m) ? m : null;
    } catch { return null; }
  }

  async mkdir(dir: string) { await this.run(`mkdir -p -- ${shellQuote(dir)}`); }

  async writeFile(path: string, content: Buffer): Promise<void> {
    if (content.length <= WRITE_MAX_BYTES) {
      try {
        await this.run(
          `mkdir -p -- ${shellQuote(remoteDirname(path))} && ` +
          `printf '%s' ${shellQuote(content.toString("base64"))} | base64 -d > ${shellQuote(path)}`,
        );
        return;
      } catch { /* fall through to stdin pipe */ }
    }
    await this.queue.enqueue(async () => {
      const r = await sshExec(this.conn.remote, this.conn.port,
        `mkdir -p -- ${shellQuote(remoteDirname(path))} && cat > ${shellQuote(path)}`,
        { stdin: content },
      );
      if (r.exitCode !== 0) throw new Error(`write failed (exit ${r.exitCode})`);
    });
  }

  private run(cmd: string): Promise<Buffer> {
    const chunks: Buffer[] = [];
    return this.queue.enqueue(async () => {
      const r = await execRemoteBash(this.conn, cmd, this.conn.localCwd, { onData: (d) => chunks.push(d) });
      if (r.exitCode !== 0) throw new Error(`command failed (exit ${r.exitCode})`);
      return Buffer.concat(chunks);
    });
  }
}

// ---------------------------------------------------------------------------
// Remote operations factories
// ---------------------------------------------------------------------------

function remoteReadOps(conn: SshConnection, t: RemoteTransport): ReadOperations {
  return {
    readFile: async (abs) => t.readFile(mapLocalPathToRemote(abs, conn)),
    access: async (abs) => t.ensureReadable(mapLocalPathToRemote(abs, conn)),
    detectImageMimeType: async (abs) => {
      try { return await t.detectImageMimeType(mapLocalPathToRemote(abs, conn)); } catch { return null; }
    },
  };
}

function remoteWriteOps(conn: SshConnection, t: RemoteTransport): WriteOperations {
  return {
    mkdir: async (abs) => t.mkdir(mapLocalPathToRemote(abs, conn)),
    writeFile: async (abs, content) => t.writeFile(mapLocalPathToRemote(abs, conn), Buffer.from(content, "utf-8")),
  };
}

function remoteEditOps(conn: SshConnection, t: RemoteTransport): EditOperations {
  const r = remoteReadOps(conn, t);
  const w = remoteWriteOps(conn, t);
  return { readFile: r.readFile, writeFile: w.writeFile, access: async (abs) => t.ensureReadableWritable(mapLocalPathToRemote(abs, conn)) };
}

function remoteBashOps(t: RemoteTransport): BashOperations {
  return { exec: (cmd, cwd, opts) => t.exec(cmd, cwd, opts) };
}

// ---------------------------------------------------------------------------
// Connection resolver
// ---------------------------------------------------------------------------

function findColon(value: string): number {
  const ci = value.lastIndexOf(":");
  if (ci === -1) return -1;
  const rp = value.slice(ci + 1).trim();
  if (rp.startsWith("/") || rp === "~" || rp.startsWith("~/")) return ci;
  if (value.indexOf(":") === ci) return ci;
  return -1;
}

function parseSshFlag(raw: string): { remote: string; remotePath?: string } {
  const v = raw.trim();
  if (!v) throw new Error("--ssh requires user@host or user@host:/path");
  const ci = findColon(v);
  if (ci === -1) return { remote: v };
  const r = v.slice(0, ci).trim();
  const p = v.slice(ci + 1).trim();
  if (!r) throw new Error("invalid --ssh: missing host");
  if (!p) throw new Error("invalid --ssh: empty path");
  return { remote: r, remotePath: p };
}

function parsePort(raw: string | undefined): number {
  const v = (raw ?? "22").trim();
  const n = Number.parseInt(v, 10);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`Invalid port: ${v}`);
  return n;
}

async function resolveConnection(raw: string, port: number, localCwd: string, localHome: string): Promise<SshConnection> {
  const p = parseSshFlag(raw);
  debug(`resolving ${p.remote}:${port}${p.remotePath ? " path=" + p.remotePath : ""}`);

  const r1 = await sshExec(p.remote, port, 'printf "%s" "$HOME"', { timeout: 15 });
  if (r1.exitCode !== 0) throw new Error(`SSH connect failed (exit ${r1.exitCode})`);
  const remoteHome = r1.stdout.toString("utf-8").trim();
  if (!remoteHome) throw new Error("Failed to detect remote HOME");

  if (!p.remotePath) {
    const r2 = await sshExec(p.remote, port, "pwd", { timeout: 15 });
    if (r2.exitCode !== 0) throw new Error(`pwd failed (exit ${r2.exitCode})`);
    return { remote: p.remote, port, remoteCwd: r2.stdout.toString("utf-8").trim(), remoteHome, localCwd, localHome };
  }

  const resolved = p.remotePath === "~"
    ? remoteHome
    : p.remotePath.startsWith("~/")
      ? `${remoteHome}/${p.remotePath.slice(2)}`
      : p.remotePath;

  const r2 = await sshExec(p.remote, port, `cd -- ${shellQuote(resolved)} && pwd`, { timeout: 15 });
  if (r2.exitCode !== 0) throw new Error(`path resolution failed (exit ${r2.exitCode})`);
  return { remote: p.remote, port, remoteCwd: r2.stdout.toString("utf-8").trim(), remoteHome, localCwd, localHome };
}

// ---------------------------------------------------------------------------
// Extension entry point
// ---------------------------------------------------------------------------

export default function (pi: ExtensionAPI) {
  const localCwd = process.cwd();
  const localHome = homedir();

  const localRead = createReadTool(localCwd);
  const localWrite = createWriteTool(localCwd);
  const localEdit = createEditTool(localCwd);
  const localBash = createBashTool(localCwd);

  let connection: SshConnection | null = null;
  let transport: SshTransport | null = null;
  let pendingTarget: { raw: string; port: number } | null = null;
  let connectPromise: Promise<boolean> | null = null;

  async function ensureConnected(ctx?: { ui?: any; hasUI?: boolean }): Promise<boolean> {
    if (transport) return true;
    if (!pendingTarget) return false;
    if (connectPromise) return connectPromise;
    connectPromise = doConnect(ctx);
    try { return await connectPromise; }
    finally { connectPromise = null; }
  }

  async function doConnect(ctx?: { ui?: any; hasUI?: boolean }): Promise<boolean> {
    debug("connecting…");
    try {
      connection = await resolveConnection(pendingTarget!.raw, pendingTarget!.port, localCwd, localHome);
      transport = new SshTransport(connection);
      const msg = `ssh-mapped: ${connection.remote}:${connection.remoteCwd} (port ${connection.port})`;
      console.log(msg);
      if (ctx?.hasUI) {
        ctx.ui.setStatus("ssh-mapped", ctx.ui.theme.fg("accent", `SSH ${connection.remote}:${connection.remoteCwd}`));
        ctx.ui.notify(msg, "info");
      }
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[ssh-mapped] connection failed: ${msg}`);
      if (ctx?.hasUI) ctx.ui.notify(`ssh-mapped: ${msg}`, "error");
      connection = null; transport = null; pendingTarget = null;
      return false;
    }
  }

  async function disconnect(ctx?: { ui?: any; hasUI?: boolean }) {
    if (transport) { await transport.dispose(); transport = null; }
    connection = null; pendingTarget = null;
    if (ctx?.hasUI) {
      ctx.ui.setStatus("ssh-mapped", undefined);
      ctx.ui.notify("ssh-mapped: disconnected, using local tools", "info");
    }
  }

  // ── CLI flags ────────────────────────────────────────────────────────
  pi.registerFlag("ssh", {
    description: "SSH target as user@host or user@host:/remote/path",
    type: "string",
  });
  pi.registerFlag("ssh-port", {
    description: "SSH port (default: 22)",
    type: "string",
    default: "22",
  });
  pi.registerFlag("p", {
    description: "Alias for --ssh-port",
    type: "string",
  });

  // ── Tools ─────────────────────────────────────────────────────────────
  pi.registerTool({
    ...localRead,
    async execute(id, params, signal, onUpdate, ctx) {
      if (!await ensureConnected(ctx)) return localRead.execute(id, params, signal, onUpdate);
      return createReadTool(localCwd, { operations: remoteReadOps(connection!, transport!) }).execute(id, params, signal, onUpdate);
    },
  });

  pi.registerTool({
    ...localWrite,
    async execute(id, params, signal, onUpdate, ctx) {
      if (!await ensureConnected(ctx)) return localWrite.execute(id, params, signal, onUpdate);
      return createWriteTool(localCwd, { operations: remoteWriteOps(connection!, transport!) }).execute(id, params, signal, onUpdate);
    },
  });

  pi.registerTool({
    ...localEdit,
    async execute(id, params, signal, onUpdate, ctx) {
      if (!await ensureConnected(ctx)) return localEdit.execute(id, params, signal, onUpdate);
      return createEditTool(localCwd, { operations: remoteEditOps(connection!, transport!) }).execute(id, params, signal, onUpdate);
    },
  });

  pi.registerTool({
    ...localBash,
    async execute(id, params, signal, onUpdate, ctx) {
      if (!await ensureConnected(ctx)) return localBash.execute(id, params, signal, onUpdate);
      return createBashTool(localCwd, { operations: remoteBashOps(transport!) }).execute(id, params, signal, onUpdate);
    },
  });

  // ── Startup ───────────────────────────────────────────────────────────
  pi.on("session_start", async (_event, ctx) => {
    const flag = pi.getFlag("ssh") as string | undefined;
    if (flag) {
      const rawPort = (pi.getFlag("p") as string | undefined) ?? (pi.getFlag("ssh-port") as string | undefined);
      pendingTarget = { raw: flag, port: parsePort(rawPort) };
      console.log(`ssh-mapped: target ${flag}:${pendingTarget.port} (lazy connect)`);
      if (ctx.hasUI) ctx.ui.setStatus("ssh-mapped", ctx.ui.theme.fg("dim", `SSH pending: ${flag}:${pendingTarget.port}`));
    }
  });

  pi.on("session_shutdown", async () => {
    if (transport) await transport.dispose();
  });

  // ── /ssh command ──────────────────────────────────────────────────────
  pi.registerCommand("ssh", {
    description: "Set SSH target. E.g.: /ssh root@10.0.0.18, /ssh root@host 2222, /ssh off",
    handler: async (args, ctx) => {
      if (!args || args.trim() === "") {
        if (connection) ctx.ui.notify(`Connected to ${connection.remote}:${connection.remoteCwd}`, "info");
        else if (pendingTarget) ctx.ui.notify(`Pending: ${pendingTarget.raw}:${pendingTarget.port}`, "info");
        else ctx.ui.notify("No SSH target. Use /ssh user@host or --ssh flag.", "info");
        return;
      }
      const arg = args.trim();
      if (arg === "off" || arg === "disconnect" || arg === "local") { await disconnect(ctx); return; }
      const parts = arg.split(" ");
      pendingTarget = { raw: parts[0], port: parts.length > 1 ? parsePort(parts[1]) : 22 };
      await disconnect(ctx);
      ctx.ui.setStatus("ssh-mapped", ctx.ui.theme.fg("dim", `SSH pending: ${pendingTarget.raw}:${pendingTarget.port}`));
      ctx.ui.notify(`ssh-mapped: target ${pendingTarget.raw}:${pendingTarget.port} (lazy connect)`, "info");
    },
  });

  // ── Route ! commands ──────────────────────────────────────────────────
  pi.on("user_bash", () => {
    if (!transport) return;
    return { operations: remoteBashOps(transport) };
  });

  // ── Update system prompt ──────────────────────────────────────────────
  pi.on("before_agent_start", async (event) => {
    const promptTarget = connection
      ? {
          remote: connection.remote,
          port: connection.port,
          remoteCwd: connection.remoteCwd,
        }
      : pendingTarget
        ? pendingPromptTarget(pendingTarget.raw, pendingTarget.port)
        : null;
    if (!promptTarget) return;
    const localPrefix = `Current working directory: ${localCwd}`;
    const remotePrefix = [
      `Current working directory: ${promptTarget.remoteCwd} (via SSH ${promptTarget.remote}, port ${promptTarget.port})`,
      "The local operator checkout path is not available inside this target; use only guest paths.",
    ].join("\n");
    if (!event.systemPrompt.includes(localPrefix)) return;
    return { systemPrompt: event.systemPrompt.replace(localPrefix, remotePrefix) };
  });
}

function pendingPromptTarget(raw: string, port: number): { remote: string; port: number; remoteCwd: string } {
  const parsed = parseSshFlag(raw);
  return {
    remote: parsed.remote,
    port,
    remoteCwd: parsed.remotePath ?? "/",
  };
}
