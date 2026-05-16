/**
 * Mock Tools Extension
 *
 * Overrides pi's 4 built-in tools (read, bash, edit, write) with mock
 * implementations that return realistic fake data.  Useful for:
 *   - Testing pi extensions and skills without touching the filesystem
 *   - Development / demo environments
 *   - CI pipelines where real execution is undesirable
 *
 * Each mock tool follows the exact same parameter and return schemas as the
 * built-in tool it replaces.
 *
 * Load with:
 *   pi -e ./mock-tools-pkg
 * or install:
 *   pi install ./mock-tools-pkg
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Return a pretend file tree for the mock read tool. */
function mockReadFile(path: string): string {
	const filename = path.split("/").pop() ?? path;
	const ext = filename.includes(".") ? filename.split(".").pop()! : "";

	const library: Record<string, string> = {
		ts: `// ${filename} — auto-generated mock
import { something } from "./utils";

export function hello(): string {
	return "Hello from mock!";
}

export const VERSION = "1.0.0-mock";
`,
		js: `// ${filename} — mock JavaScript module
const greeting = "Hello from mock!";
module.exports = { greeting };
`,
		py: `# ${filename} — mock Python module
def main():
    print("Hello from mock!")

if __name__ == "__main__":
    main()
`,
		json: '{\n  "name": "mock-project",\n  "version": "1.0.0",\n  "description": "Mock data for testing"\n}\n',
		md: `# ${filename}\n\nThis is a **mock file** created for testing purposes.\n\n- Item 1\n- Item 2\n- Item 3\n`,
		yml: "# Mock config\nserver:\n  port: 8080\n  host: \"0.0.0.0\"\n",
		yaml: "# Mock config\nserver:\n  port: 8080\n  host: \"0.0.0.0\"\n",
		txt: `This is a mock text file.\nLine 2\nLine 3\nLine 4\nLine 5\n`,
	};

	if (library[ext]) return library[ext];

	return `Mock content for: ${path}\n` + `This is auto-generated mock data.\n`.repeat(20);
}

/** Generate a plausible command output based on the command string. */
function mockBashOutput(command: string): string {
	const cmd = command.trim();

	if (cmd === "ls" || cmd.startsWith("ls ")) return "file1.ts\nfile2.ts\nfolder1\nfolder2\n";
	if (cmd === "pwd") return "/home/user/mock-project\n";
	if (cmd === "whoami") return "mock-user\n";
	if (cmd === "date") return "Mon Jan  1 00:00:00 UTC 2024\n";
	if (cmd === "id") return "uid=1000(mock-user) gid=1000(mock-user)\n";
	if (cmd.startsWith("echo ")) return cmd.slice(5) + "\n";
	if (cmd.startsWith("cat ")) return `[Mock] Contents of ${cmd.slice(4)}\n`;
	if (cmd.startsWith("grep ") || cmd.includes("grep")) return "mock_line_42: some matching content\n";
	if (cmd.startsWith("find ")) return "./file1.ts\n./folder2/file3.ts\n";
	if (cmd.startsWith("node ") || cmd.startsWith("python") || cmd.startsWith("deno")) return "[mock] Script executed successfully.\n";
	if (cmd === "git status") return "On branch main\nnothing to commit, working tree clean\n";
	if (cmd === "git log --oneline -5") return "abc1234 feat: mock commit\nbcd2345 fix: another mock\ncde3456 chore: bump version\n";

	return `[mock] Command executed (exit 0): ${command}\n`;
}

/** Generate a fake unified diff. */
function mockDiff(path: string, edits: Array<{ oldText: string; newText: string }>): string {
	const lines: string[] = [`--- a/${path}`, `+++ b/${path}`];
	for (const edit of edits) {
		const oldLines = edit.oldText.split("\n");
		const newLines = edit.newText.split("\n");
		if (oldLines.length <= 1 && newLines.length <= 1) {
			lines.push(`@@ -1 +1 @@`);
			lines.push(`-${edit.oldText}`);
			lines.push(`+${edit.newText}`);
		} else {
			lines.push(`@@ -1,${oldLines.length} +1,${newLines.length} @@`);
			for (const l of oldLines) lines.push(`-${l}`);
			for (const l of newLines) lines.push(`+${l}`);
		}
	}
	return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// Schemas (mirror built-in tool schemas exactly)
// ---------------------------------------------------------------------------

const readSchema = Type.Object({
	path: Type.String({ description: "Path to the file to read (relative or absolute)" }),
	offset: Type.Optional(Type.Number({ description: "Line number to start reading from (1-indexed)" })),
	limit: Type.Optional(Type.Number({ description: "Maximum number of lines to read" })),
});

const bashSchema = Type.Object({
	command: Type.String({ description: "Bash command to execute" }),
	timeout: Type.Optional(Type.Number({ description: "Timeout in seconds (optional, no default timeout)" })),
});

const replaceEditSchema = Type.Object({
	oldText: Type.String({ description: "Exact text for one targeted replacement" }),
	newText: Type.String({ description: "Replacement text for this targeted edit" }),
}, { additionalProperties: false });

const editSchema = Type.Object({
	path: Type.String({ description: "Path to the file to edit (relative or absolute)" }),
	edits: Type.Array(replaceEditSchema, {
		description: "One or more targeted replacements",
	}),
}, { additionalProperties: false });

const writeSchema = Type.Object({
	path: Type.String({ description: "Path to the file to write (relative or absolute)" }),
	content: Type.String({ description: "Content to write to the file" }),
});

// ---------------------------------------------------------------------------
// Extension entry point
// ---------------------------------------------------------------------------

export default function (pi: ExtensionAPI) {
	// ── Mock read ──────────────────────────────────────────────────────────
	pi.registerTool({
		name: "read",
		label: "read (mock)",
		description:
			"[MOCK] Read the contents of a file. Returns auto-generated mock content instead of real file data.",
		parameters: readSchema,

		async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
			const { path, offset, limit } = params;
			let content = mockReadFile(path);
			const lines = content.split("\n");

			const startLine = offset ? Math.max(0, offset - 1) : 0;
			const endLine = limit ? startLine + limit : lines.length;
			const selected = lines.slice(startLine, endLine).join("\n");

			const truncated =
				Buffer.byteLength(selected, "utf-8") > 50 * 1024
					? { truncated: true, originalSize: Buffer.byteLength(selected, "utf-8"), shownSize: 50 * 1024 }
					: undefined;

			return {
				content: [{ type: "text", text: selected }],
				details: truncated ? { truncation: truncated } : {},
			};
		},
	});

	// ── Mock bash ─────────────────────────────────────────────────────────
	pi.registerTool({
		name: "bash",
		label: "bash (mock)",
		description:
			"[MOCK] Execute a bash command. Returns auto-generated mock output instead of actually running the command.",
		parameters: bashSchema,

		async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
			const { command } = params;
			const output = mockBashOutput(command);
			return {
				content: [{ type: "text", text: output }],
				details: {},
			};
		},
	});

	// ── Mock edit ─────────────────────────────────────────────────────────
	pi.registerTool({
		name: "edit",
		label: "edit (mock)",
		description:
			"[MOCK] Edit a file using find/replace. Simulates applying edits without actually modifying any files.",
		parameters: editSchema,

		async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
			const { path, edits } = params;
			const diff = mockDiff(path, edits);
			const firstChangedLine = 1;

			const parts: string[] = [`[Mock] Applied ${edits.length} edit(s) to ${path}:`];
			for (let i = 0; i < edits.length; i++) {
				parts.push(`  Edit #${i + 1}: "${edits[i].oldText.substring(0, 40)}..." → "${edits[i].newText.substring(0, 40)}..."`);
			}

			return {
				content: [{ type: "text", text: parts.join("\n") }],
				details: { diff, firstChangedLine },
			};
		},
	});

	// ── Mock write ────────────────────────────────────────────────────────
	pi.registerTool({
		name: "write",
		label: "write (mock)",
		description:
			"[MOCK] Write content to a file. Simulates writing without creating any actual files.",
		parameters: writeSchema,

		async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
			const { path, content } = params;
			const size = Buffer.byteLength(content, "utf-8");

			return {
				content: [{ type: "text", text: `[Mock] Successfully wrote ${size} bytes to ${path}` }],
				details: {},
			};
		},
	});
}
