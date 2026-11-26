# Pi-Simple-Steer

Regex-based command interception for [pi](https://github.com/earendil-works/pi-coding-agent). Blocks dangerous or sensitive tool calls and injects steering messages to redirect the LLM.

## How it works

Every `bash`, `read`, `write`, and `edit` call is checked against an ordered rule list — first match wins:

- **block** — the tool call is refused outright, and a steer message tells the LLM what to do instead
- **confirm** — a TUI dialog asks the user; a denial blocks the call and sends the same steer message

## Default rules

Ships with 422 rules derived from [hardstop-patterns](https://github.com/frmoretto/hardstop-patterns) (MIT) — 180 bash-dangerous, 71 read-dangerous, and 11 read-sensitive patterns — plus additions: `.env` access blocked on every tool, `.git/` writes confirmed, and guards for sudo, git, npm, supabase, and package.json edits. `.env` rules are evaluated first.

## Commands

| Command | What it does |
|---|---|
| `/simple-steer init` | Copy default rules to `.pi/steer.json` for editing |
| `/simple-steer on` / `off` | Enable or disable interception |
| `/simple-steer status` | Show current state and active rules |
| `/simple-steer reload` | Reload rules from config files |
| `/simple-steer list` | List all rules |

## Config

Rules merge from two locations, project taking precedence:

- `~/.pi/agent/steer.json` (global)
- `.pi/steer.json` (project-local, after trust)

Each rule specifies the tool it applies to, a regex pattern, an action (`block` or `confirm`), a human-readable explanation, and the steer message sent to the LLM.

## License

MIT (see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for the hardstop-patterns attribution).

---

Built and used in production by [Tech4ge](https://tech4ge.au) — managed agentic systems for Australian mid-market businesses. We run our own company on these tools.
