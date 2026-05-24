# ssh-mapped — Pi SSH Transport Package

Route pi's 4 core tools (`read`, `bash`, `edit`, `write`) over SSH to a remote host. Works transparently — the tools operate on the remote filesystem as if they were local.

## Features

- **Lazy connection** — SSH connects on the first tool call, not at startup
- **Transparent path mapping** — `~/project` on local → `~/project` on remote automatically
- **All 4 tools** — read, bash, edit, write all work remotely with full features (streaming, truncation, image detection)
- **Dual use** — works alongside local tools; just don't set an SSH target
- **Runtime switching** — change or disconnect the SSH target mid-session with `/ssh`

## Usage

```bash
# Via CLI flag (auto-connects on first tool call):
pi --ssh root@10.0.0.18 -e ./ssh-mapped-pkg
pi --ssh root@10.0.0.18:/remote/project -e ./ssh-mapped-pkg
pi --ssh root@10.0.0.18 --ssh-port 2222 -e ./ssh-mapped-pkg
pi --ssh root@10.0.0.18 -p 2222 -e ./ssh-mapped-pkg   # -p is alias for --ssh-port

# Install:
pi install ./ssh-mapped-pkg

# Or install project-local:
pi install -l ./ssh-mapped-pkg
```

### Runtime commands

Once loaded, use `/ssh` in the chat:

```
/ssh root@10.0.0.18             # set target (lazy connect)
/ssh root@10.0.0.18 2222        # with custom port
/ssh root@10.0.0.18:/var/www    # with remote path
/ssh off                         # disconnect, fall back to local tools
/ssh                             # show current connection status
```

## How it works

The extension wraps pi's built-in tool creation functions (`createReadTool`, `createBashTool`, `createWriteTool`, `createEditTool`) with custom **pluggable operations** that route file I/O and command execution over SSH. The real pi tools still own validation, rendering, output truncation, diffing, and mutation queueing.

- Uses one-shot non-interactive SSH bash processes for bash tool calls
- Streams remote stdout and stderr into pi's normal bash output accumulator
- Closes command stdin with `/dev/null`, matching local pi bash execution
- Terminates the remote command process group on timeout
- Uses one-shot SSH for binary file reads and large writes
- **Lazy connection** — the SSH handshake only happens when the LLM first calls a tool
- Paths are automatically mapped: `localCwd/file.ts` → `remoteCwd/file.ts`, `~/file` → `~/file`

## Path mapping

| Local path | Remote path |
|---|---|
| `~/foo.txt` | `~/foo.txt` |
| `/home/user/proj/src/bar.ts` | `$remoteCwd/src/bar.ts` (if cwd matches) |
| Any other path | Passed through as-is |

## Looking for remote pi agent

*Future:* The extension can be extended to detect a pi agent running on the remote host and delegate tool calls to it. For now, it operates the 4 tools directly over SSH.
