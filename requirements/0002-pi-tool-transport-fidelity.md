# 0002 Pi Tool Transport Fidelity

## Requirements

`pi-ssh-mapped` must use Pi's real built-in tool definitions for `read`, `write`, `edit`, and `bash`. The extension may replace only the tool operation backends needed to cross the SSH boundary.

Remote `read`, `write`, and `edit` must preserve Pi's local path resolution, rendering, diffing, mutation queueing, and validation behavior by delegating to the real Pi tools with remote filesystem operations.

Remote `bash` must preserve Pi's local process semantics as closely as SSH allows:

- one fresh shell per tool call
- stdout and stderr streamed as pipes into Pi's normal output accumulator
- command stdin closed with `/dev/null`
- no login shell profile and no interactive terminal
- timeout and abort terminate the command process group
- non-zero exit and timeout errors are surfaced through Pi's real bash tool wrapper

Any divergence from local Pi behavior must be documented as an SSH boundary constraint, not hidden in custom tool behavior.

## Regression Tests

`npm test` covers the local generated wrapper shape and timeout exit behavior.

`PI_SSH_MAPPED_TEST_REMOTE=<user@host> npm run test:real-ssh` must be run against a real SSH target for transport changes. It verifies no TTY, closed stdin, timeout completion, and a clean command after timeout.
