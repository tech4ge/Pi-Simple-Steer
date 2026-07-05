# Third-Party Notices

## hardstop-patterns

The default interception rules in `default-rules.json` are derived from the [hardstop-patterns](https://github.com/frmoretto/hardstop-patterns) library by Francesco Marinoni Moretto (ClarityDome).

License: MIT

Original license text: https://github.com/frmoretto/hardstop-patterns/blob/main/LICENSE

The patterns have been converted from hardstop-patterns' JSON format into pi-simple-steer's `SteerRule` schema. The original 428 regex patterns (180 bash-dangerous, 74 bash-safe, 71 read-dangerous, 11 read-sensitive, 92 read-safe) have been adapted, with the following modifications:

- bash-safe patterns are not included (pi-simple-steer uses first-match-wins, not allowlisting)
- read-dangerous patterns are applied to read, write, and edit tools (original only applies to reads)
- .env file rules are overridden from "confirm" to "block" action
- Additional rules added for .git/, package.json, supabase, git-specific destructive operations, npm publish, and sudo
- Steering messages tailored for LLM agent context
