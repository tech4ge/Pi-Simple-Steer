/**
 * pi-simple-steer
 *
 * Regex-based command interception for pi. Blocks dangerous or sensitive
 * tool calls and injects steering messages to redirect the LLM.
 *
 * Two actions:
 *   "block"    — tool call is blocked, steer message sent (no appeal)
 *   "confirm"  — TUI dialog asks the user; deny → block + steer
 *
 * Config files (merged, project takes precedence):
 *   ~/.pi/agent/steer.json       (global)
 *   .pi/steer.json               (project-local, after trust)
 *
 * Commands:
 *   /simple-steer init           — copy default rules to .pi/steer.json
 *   /simple-steer on             — enable interception
 *   /simple-steer off            — disable interception
 *   /simple-steer status        — show current state and active rules
 *   /simple-steer reload         — reload rules from config files
 *   /simple-steer list           — list all rules
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

// ─── Types ────────────────────────────────────────────────────────────

type ToolName = "bash" | "read" | "write" | "edit";
type SteerAction = "block" | "confirm";

interface SteerRule {
	tool: ToolName;
	pattern: string;
	flags?: string;
	action?: SteerAction; // defaults to "confirm"
	explanation: string;
	message: string;
	enabled?: boolean; // defaults to true
}

interface CompiledRule extends SteerRule {
	regex: RegExp;
	resolvedAction: SteerAction; // resolved from action (no undefined)
	resolvedEnabled: boolean; // resolved from enabled (no undefined)
}

// ─── Default Rules ─────────────────────────────────────────────────────
//
// Derived from hardstop-patterns (MIT, https://github.com/frmoretto/hardstop-patterns)
// 180 bash-dangerous + 71 read-dangerous + 11 read-sensitive patterns,
// plus our own additions (.env block, .git/, package.json, supabase, git, npm, sudo).
//
// Total: 422 rules. Evaluation order: first match wins.
// .env block rules are placed first so they take priority.
//
// The defaults are loaded from default-rules.json adjacent to this file.
// Running /simple-steer init writes these defaults to .pi/steer.json.

// default-rules.json lives next to this file. jiti provides __dirname.
const DEFAULT_RULES: SteerRule[] = JSON.parse(
	readFileSync(join(__dirname, "default-rules.json"), "utf-8"),
);

// ─── Config Loading ────────────────────────────────────────────────────

function loadRulesFromConfig(cwd: string): SteerRule[] {
	const globalPath = join(getAgentDir(), "steer.json");
	const projectPath = join(cwd, ".pi", "steer.json");

	let globalRules: SteerRule[] = [];
	let projectRules: SteerRule[] = [];

	if (existsSync(globalPath)) {
		try {
			const content = readFileSync(globalPath, "utf-8");
			globalRules = JSON.parse(content);
		} catch (err) {
			console.error(`[simple-steer] Failed to load global rules from ${globalPath}: ${err}`);
		}
	}

	if (existsSync(projectPath)) {
		try {
			const content = readFileSync(projectPath, "utf-8");
			projectRules = JSON.parse(content);
		} catch (err) {
			console.error(`[simple-steer] Failed to load project rules from ${projectPath}: ${err}`);
		}
	}

	// Project rules are appended after global rules; both are used
	return [...globalRules, ...projectRules];
}

function compileRules(rules: SteerRule[]): CompiledRule[] {
	const compiled: CompiledRule[] = [];

	for (const rule of rules) {
		try {
			const regex = new RegExp(rule.pattern, rule.flags ?? "");
			compiled.push({
				...rule,
				regex,
				resolvedAction: rule.action ?? "confirm",
				resolvedEnabled: rule.enabled ?? true,
			});
		} catch (err) {
			console.error(
				`[simple-steer] Invalid regex pattern "${rule.pattern}": ${err}. Skipping rule.`,
			);
		}
	}

	return compiled;
}

// ─── Matching ──────────────────────────────────────────────────────────

/** Extract the match target from a tool call event input. */
function getMatchTarget(toolName: string, input: Record<string, unknown>): string | null {
	if (toolName === "bash") {
		return typeof input.command === "string" ? input.command : null;
	}
	// read, write, edit — match against the path
	if (toolName === "read" || toolName === "write" || toolName === "edit") {
		return typeof input.path === "string" ? input.path : null;
	}
	return null;
}

// ─── Extension ─────────────────────────────────────────────────────────

export default function simpleSteer(pi: ExtensionAPI) {
	let rules: CompiledRule[] = [];
	let enabled = true;
	let interceptCount = 0;

	// ─── Load & compile rules ──────────────────────────────────────

	function loadAndCompile(cwd: string): number {
		const raw = loadRulesFromConfig(cwd);
		if (raw.length === 0) {
			// No config files found — use defaults
			rules = compileRules(DEFAULT_RULES);
		} else {
			rules = compileRules(raw);
		}
		return rules.length;
	}

	// ─── Status line ──────────────────────────────────────────────

	function updateStatus(ctx: ExtensionContext | ExtensionCommandContext) {
		if (!enabled) {
			ctx.ui.setStatus("simple-steer", ctx.ui.theme.fg("dim", "steer:off"));
			return;
		}
		const activeCount = rules.filter((r) => r.resolvedEnabled).length;
		const color = interceptCount > 0 ? "warning" : "muted";
		ctx.ui.setStatus(
			"simple-steer",
			ctx.ui.theme.fg(color, `steer:${activeCount}${interceptCount > 0 ? ` (${interceptCount} blocked)` : ""}`),
		);
	}

	// ─── tool_call handler ────────────────────────────────────────

	pi.on("tool_call", async (event, ctx) => {
		if (!enabled) return undefined;

		const { toolName, input } = event;

		for (const rule of rules) {
			if (!rule.resolvedEnabled) continue;
			if (rule.tool !== toolName) continue;

			// Get the relevant string to match against
			const target = getMatchTarget(toolName, input as Record<string, unknown>);

			if (target === null) continue;
			if (!rule.regex.test(target)) continue;

			// ─── Match found ────────────────────────────────────

			const action = rule.resolvedAction;

			if (action === "confirm") {
				// Ask the user
				if (!ctx.hasUI) {
					// No UI available — block by default for safety
					interceptCount++;
					updateStatus(ctx);
					pi.sendMessage(
						{
							customType: "simple-steer",
							content: `⛔ Intercepted ${toolName}: ${rule.message}`,
							display: true,
							details: { tool: toolName, pattern: rule.pattern, action: "block" },
						},
						{ deliverAs: "steer" },
					);
					return { block: true, reason: rule.message };
				}

				const matchedSnippet = target.length > 80 ? target.slice(0, 77) + "..." : target;
				const allow = await ctx.ui.confirm(
					`⚠️ Intercepted: ${toolName}`,
					`${matchedSnippet}\n\n${rule.explanation}\n\n${rule.message}`,
				);

				if (allow) {
					// User approved — let it through
					return undefined;
				}
			}

			// Block (either action: "block" or user denied the confirm)
			if (ctx.hasUI) {
				ctx.ui.notify(`⛔ Blocked ${toolName}: ${rule.message}`, "warning");
			}

			interceptCount++;
			updateStatus(ctx);

			// Send steering message
			pi.sendMessage(
				{
					customType: "simple-steer",
					content: `⛔ Intercepted ${toolName}: ${rule.message}`,
					display: true,
					details: { tool: toolName, pattern: rule.pattern, matched: target, action },
				},
				{ deliverAs: "steer" },
			);

			return { block: true, reason: rule.message };
		}

		return undefined;
	});

	// ─── /simple-steer command ────────────────────────────────────

	pi.registerCommand("simple-steer", {
		description: "Manage simple-steer interception rules",
		getArgumentCompletions(prefix: string) {
			const commands = ["init", "on", "off", "status", "reload", "list"];
			const filtered = commands.filter((c) => c.startsWith(prefix));
			return filtered.length > 0
				? filtered.map((c) => ({ value: c, label: c }))
				: null;
		},
		handler: async (args, ctx) => {
			const subcommand = (args ?? "").trim().split(/\s+/)[0];

			switch (subcommand) {
				// ─── init ────────────────────────────────────────
				case "init": {
					const projectPath = join(ctx.cwd, ".pi", "steer.json");

					if (existsSync(projectPath)) {
						const overwrite = await ctx.ui.confirm(
							"steer.json already exists",
							"Overwrite .pi/steer.json with default rules?",
						);
						if (!overwrite) {
							ctx.ui.notify("Init cancelled — existing file kept.", "info");
							return;
						}
					}

					// Ensure .pi/ directory exists
					const piDir = join(ctx.cwd, ".pi");
					if (!existsSync(piDir)) {
						mkdirSync(piDir, { recursive: true });
					}

					writeFileSync(projectPath, JSON.stringify(DEFAULT_RULES, null, 2) + "\n", "utf-8");
					ctx.ui.notify(`Default rules written to ${projectPath}`, "info");

					// Reload rules
					loadAndCompile(ctx.cwd);
					updateStatus(ctx);
					return;
				}

				// ─── on ──────────────────────────────────────────
				case "on": {
					enabled = true;
					ctx.ui.notify("simple-steer enabled", "info");
					updateStatus(ctx);
					return;
				}

				// ─── off ─────────────────────────────────────────
				case "off": {
					enabled = false;
					ctx.ui.notify("simple-steer disabled", "info");
					updateStatus(ctx);
					return;
				}

				// ─── status ─────────────────────────────────────
				case "status": {
					const activeCount = rules.filter((r) => r.resolvedEnabled).length;
					const blockCount = rules.filter((r) => r.resolvedEnabled && r.resolvedAction === "block").length;
					const confirmCount = rules.filter((r) => r.resolvedEnabled && r.resolvedAction === "confirm").length;
					const disabledCount = rules.filter((r) => !r.resolvedEnabled).length;
					const globalPath = join(getAgentDir(), "steer.json");
					const projectPath = join(ctx.cwd, ".pi", "steer.json");
					const hasGlobal = existsSync(globalPath);
					const hasProject = existsSync(projectPath);

					ctx.ui.notify(
						[
							`simple-steer: ${enabled ? "✓ enabled" : "✗ disabled"}`,
							`  Rules: ${activeCount} active (${blockCount} block, ${confirmCount} confirm)${disabledCount > 0 ? `, ${disabledCount} disabled` : ""}`,
							`  Interceptions this session: ${interceptCount}`,
							`  Config: ${hasGlobal ? globalPath : "(no global)"}${hasProject ? ", " + projectPath : ", (no project)"}`,
						].join("\n"),
						"info",
					);
					return;
				}

				// ─── reload ──────────────────────────────────────
				case "reload": {
					const count = loadAndCompile(ctx.cwd);
					ctx.ui.notify(`Reloaded ${count} rule(s)`, "info");
					updateStatus(ctx);
					return;
				}

				// ─── list ────────────────────────────────────────
				case "list": {
					if (rules.length === 0) {
						ctx.ui.notify("No rules loaded. Use /simple-steer init or create .pi/steer.json", "info");
						return;
					}

					const lines = rules.map((r) => {
						const status = r.resolvedEnabled ? "✓" : "✗";
						const action = r.resolvedAction === "block" ? "⛔" : "⚠️";
						return `  ${status} ${action} [${r.tool}] /${r.pattern}/${r.flags ?? ""} — ${r.explanation.slice(0, 60)}`;
					});

					ctx.ui.notify(`Rules (${rules.length}):\n${lines.join("\n")}`, "info");
					return;
				}

				// ─── default ─────────────────────────────────────
				default: {
					ctx.ui.notify(
						"Usage: /simple-steer <init|on|off|status|reload|list>",
						"info",
					);
					return;
				}
			}
		},
	});

	// ─── Session lifecycle ────────────────────────────────────────

	pi.on("session_start", async (_event, ctx) => {
		// Reset session state
		interceptCount = 0;
		enabled = true;

		// Load rules from config files
		loadAndCompile(ctx.cwd);
		updateStatus(ctx);
	});
}
