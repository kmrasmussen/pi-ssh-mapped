# Mock Tools — Pi Package

Overrides pi's 4 built-in tools (`read`, `bash`, `edit`, `write`) with **mock implementations** that return realistic fake data instead of touching the real filesystem or executing commands.

## Use Cases

- **Testing** pi extensions and skills in isolation
- **Development / demos** where you don't want side effects
- **CI pipelines** that shouldn't write to disk or run real commands
- **Training / onboarding** — let people experiment safely

## Return Schemas

Each mock tool follows the **exact same parameter and return schemas** as the built-in tool it replaces:

| Tool    | Parameters                                  | Return Content + Details                        |
| ------- | ------------------------------------------- | ----------------------------------------------- |
| `read`  | `{ path, offset?, limit? }`                 | `TextContent[]` + `{ truncation?: TruncationResult }` |
| `bash`  | `{ command, timeout? }`                     | `TextContent[]` + `{}`                          |
| `edit`  | `{ path, edits: [{ oldText, newText }] }`   | `TextContent[]` + `{ diff, firstChangedLine }`  |
| `write` | `{ path, content }`                         | `TextContent[]` + `{}`                          |

## Installation

```bash
# Quick test (ephemeral):
pi -e /path/to/mock-tools-pkg

# Install globally:
pi install /path/to/mock-tools-pkg

# Install project-local:
pi install -l /path/to/mock-tools-pkg
```

## How It Works

The extension uses `pi.registerTool()` to register tools with the **same names** as pi's built-in tools (`read`, `bash`, `edit`, `write`). When pi sees a tool registration with a name that matches a built-in, the new registration **overrides** the built-in. All tool calls from the LLM are then routed to the mock implementations.

- `read` — generates fake file content based on the file extension (`.ts`, `.js`, `.py`, `.json`, `.md`, `.yml`, `.txt`, etc.)
- `bash` — returns plausible command output for common commands (`ls`, `pwd`, `git status`, `echo`, etc.)
- `edit` — simulates applying edits and returns a fake unified diff
- `write` — reports success without writing any files

## Uninstall

```bash
pi remove ./mock-tools-pkg
# or with the path you installed from
```

After removal, pi falls back to the real built-in tools automatically.
