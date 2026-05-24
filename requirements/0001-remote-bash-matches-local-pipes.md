# 0001 Remote Bash Matches Local Pipe Semantics

## Requirements

Parfit runs that use `pi-ssh-mapped` execute Pi bash commands over SSH. The remote bash transport must preserve Pi's local bash semantics: command stdout and stderr are pipes, not an interactive terminal.

The SSH bash transport must not allocate a PTY for bash tool execution. Commands such as `npm install` must not infer an interactive terminal and flood trajectories with spinner redraw frames.

The remote shell should still set conservative non-interactive environment defaults such as `CI=1`, `NO_COLOR=1`, `TERM=dumb`, and `NPM_CONFIG_PROGRESS=false`.

Each remote bash tool call must start a fresh remote shell. The transport must not reuse a persistent command shell with marker parsing, because after timeout or abort there is no reliable guarantee that the remote shell is back at a clean prompt.

On timeout, the remote bash transport must terminate the remote process group and return a Pi-compatible `timeout:<seconds>` failure to the real Pi bash tool wrapper. The next bash tool call must run in a clean shell.

The wrapper's own timeout watcher must not inherit the SSH channel's stdout, stderr, or stdin. A short command with a long timeout must return as soon as the command exits; it must not keep the SSH session open until the timeout watcher sleep finishes.

## Regression Tests

`npm test` asserts that the generated remote bash wrapper uses a non-interactive, no-PTY process shape, closes command stdin with `/dev/null`, avoids marker parsing, exits promptly for a quick command even when a long timeout watcher exists, and exits with `124` on wrapper-enforced timeout.

`PI_SSH_MAPPED_TEST_REMOTE=root@10.0.0.16 npm run test:real-ssh` exercises a real SSH target and verifies that remote stdout is not a terminal, command stdin is closed, a quick command with a long timeout watcher exits promptly, a timed-out command exits, and the next command starts cleanly.
