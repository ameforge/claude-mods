# claude-mods

Claude Code mods, published as the `amemods` marketplace. Each mod lives in `mods/<name>/`.

## Done means green

A change is done when `pnpm lint`, `pnpm typecheck` and `pnpm test` all pass with no warnings. `pnpm lint` rewrites files, so run it before reading the final diff. Use pnpm for every install.

## Code style

Write every function as an arrow function assigned to a `const`. Biome enforces this with no auto-fix, so writing it that way first saves a lint round. Define a module-level arrow above any module-level code that calls it, since a `const` is not hoisted.

## Adding a mod

Load the `plugin-authoring` skill to build it. A mod built in a session lands in `~/.claude/dev-mods/<session id>/<name>/`, outside this repo; move it into `mods/<name>/`, then register it in three places:

1. `.claude-plugin/marketplace.json`, under `plugins`.
2. The mods table in the root `README.md`.
3. For a mod with a hooks module, the `typecheck` and `test` scripts in `package.json`, which name each such mod.

`mods/<name>/.claude-plugin/types/` is gitignored and written by the engine when it loads the mod from a folder you are editing; copy it from another mod when it is missing, or `tsc` cannot resolve `claude-code`.

## Changing a mod

- A change to behaviour bumps `version` in that mod's `.claude-plugin/plugin.json` and gets a test in `mods/<name>/tests/`, driven by a fake engine like the existing tests, with `mock.clock` where timing matters.
- Keep the mod's `README.md` (user guide) in step with the code.
- `cache-handoff` and `cache-keepalive` both time the same idle gap of the prompt cache. A change to either one's timing must account for the other: `cache-handoff` hooks `model.fork` and moves its cold time to one TTL after any fork that read the cache, which is how a `cache-keepalive` refresh delays the clear.
