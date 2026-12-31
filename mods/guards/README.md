# guards

Each guard lives in its own file under `hooks/`. `hooks/register.ts` wires them to the engine and holds no logic of its own.

| Guard         | File               | Event                                     | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------- | ------------------ | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| rg-only       | `rg-only.ts`       | `tool.call` Bash                          | Denies a recursive grep (`grep -r`, `-R`, `--recursive`) over the whole tree: no path, `.`, a parent, home, a drive root or the working folder. Points the agent to `rg`, the Grep tool or named subfolders. A recursive grep aimed at named subfolders or files, grep on one file and a pipe pass. A `                                                                                                                                                                                                                                                  | ` inside a quoted pattern is part of the pattern. |
| git-preview   | `git-preview.ts`   | `tool.call` Bash, PowerShell              | Before git reset --hard, stash (push or save), clean, checkout -- or ., checkout -f, restore (not --staged alone), switch --discard-changes, stash drop or stash clear runs, lists the files or stashes it would discard (from git status, git clean -n or git stash list) and asks Run or Cancel. Nothing to discard, no ask; none either for a copy in the session scratchpad. Follows git -C and a cd before git. Idea from worktree-guard in thieung/claude-mods (MIT).                                                                              |
| stage-guard   | `stage-guard.ts`   | `tool.call` Bash, PowerShell, Write, Edit | Before git add -A, --all, -u, . or git commit -a runs, asks Run or Cancel when it would stage any dirty file that this session never wrote through Write or Edit, whether it was dirty before the session started or changed later by another session; the deny names `git add` with this session's files instead. A file changed only by a shell command (sed, a formatter) counts as foreign. Follows git -C and a cd before git. Idea from worktree-guard in thieung/claude-mods (MIT).                                                               |
| plain-md      | `plain-md.ts`      | `tool.call` Write, Edit                   | Drops the bold and italic markers from the text a Write or Edit adds to a `.md` file, so the write goes through on the first try. Code fences and inline code are left as they are; an Edit is read in place, so a line inside a fence keeps its markers.                                                                                                                                                                                                                                                                                                |
| no-bullet     | `no-bullet.ts`     | `tool.call` Write, Edit                   | Turns a bullet character U+2022 that opens a line of a markdown file into `- `, and denies any other U+2022 in the text a Write or Edit adds to a `.md`, `.mdx`, `.txt` or `.html` file, pointing to `-` for a list item or `✓` for a chosen option. Any other file passes, so a bullet in a message string inside code is not caught.                                                                                                                                                                                                                   |
| no-credit     | `no-credit.ts`     | `tool.call` Bash, PowerShell              | Denies a git commit, gh pr create or gh pr edit whose command line carries a Co-Authored-By trailer, a "Generated with Claude" line or a robot emoji.                                                                                                                                                                                                                                                                                                                                                                                                    |
| private-terms | `private-terms.ts` | `tool.call` Bash, PowerShell, Write, Edit | In a lab repo, denies a Write or Edit whose added text, or a git commit or gh pr command line, holds a word from the `privateTerms` setting (whole word, any case). A git commit or push is also denied while a line changed since HEAD (staged or not) or an untracked file holds one, so a file written by a shell script is caught too, and text HEAD already holds is not scanned again; a push also checks the commits no remote has yet. The deny names where each word was found, or the word itself for added text, a commit message or PR text. |
| big-output    | `big-output.ts`    | `tool.call` every tool, `session.append`  | Shortens a REPL or Poll result over 20,000 characters to its first and last 5,000 before it enters the conversation. The full text goes to `guards-big-output/<call id>.txt` in the temp folder, and a line at the cut names that file. If the file cannot be written, the result stays whole. Any other tool's result over 20,000 characters stays whole and gets a note telling the agent to return only the part it needs. A call inside a REPL script is left alone, since its result goes to the script.                                            |
| repeat-error  | `repeat-error.ts`  | `tool.call` every tool                    | When the same error (same tool, same file, and the same first and last 300 characters with digits and spacing evened out) comes back a second time in a session, or a guard denies the same call again, adds a note telling the agent to change approach, or ask when none is left, instead of trying the same fix again. A failure that shows only an exit code is not counted.                                                                                                                                                                         |

## Settings

| Setting        | Default | Used by                                                                                                                                                                                                            |
| -------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `labOwners`    | empty   | private-terms. GitHub owners of your own repos, separated by spaces or commas. A repo whose `origin` one of them owns is a lab repo. Left empty, nothing is checked.                                               |
| `privateTerms` | empty   | private-terms. Words that must never reach a lab repo, such as a work ticket prefix, a client name or a work email domain, separated by spaces or commas. Left empty, nothing is checked.                          |
| `off`          | empty   | Every guard. Guards to switch off, separated by spaces or commas, such as `stage-guard no-bullet`. Read only from `~/.claude/settings.json` or `--settings`, so it applies in every repo. For one repo, see below. |

Set them with `/plugin configure guards@amemods`, or in `settings.json`:

```json
"pluginConfigs": {
  "guards@amemods": {"options": {"labOwners": "your-user your-org", "privateTerms": "ABC acme"}}
}
```

To switch a guard off in one repo only, set it to `"off"` in that repo's `.claude/settings.local.json`. The mod reads this file itself, since Claude Code ignores `pluginConfigs` in a repo's `.claude` settings, and never reads it from the committed `.claude/settings.json`:

```json
"pluginConfigs": {
  "guards@amemods": {"options": {"private-terms": "off"}}
}
```

## Bypass

git-preview and stage-guard skip their Run or Cancel dialog when the command is already allowed by the `permissions.allow` rules in the session folder's `.claude/settings.json` or `.claude/settings.local.json`, such as `Bash(git add:*)` in a vibe repo. Only the `git add`, `git commit` and work-discarding calls have to be allowed, so a `git status` or `git push` in the same line does not bring the dialog back. A call that a `cd` or `git -C` moves to another repo is judged by that repo's own `.claude/settings.local.json`: a vibe repo runs without asking, any other asks. A line with `--git-dir`, `popd` or a `cd` in parentheses must be allowed as a whole.

rg-only lets a command through when it ends with `# allow-grep-r`.

## Why no classic hooks

On Team, Enterprise and managed machines, `cc-plugin-sec-default` skips every `classic.*` hook of a plugin it does not manage. It skips their `tool.check` hooks too, so an ask returned from there never reaches the person. So git-preview and stage-guard ask in their own dialog from `tool.call` instead of `classic.PreToolUse`.

## Known limits

- The allow rules in `~/.claude/settings.json` are not read, only those of the session folder and of the repo a command moves to.
- no-credit reads the command line only, so a message passed with `git commit -F <file>` is not checked.
- private-terms catches a file a shell writes at the next commit or push, not when it is written.
- A guard set to `"off"` in a repo is read from the session folder, so a Write into another repo or a `git -C` into one still follows the session folder's settings.
- rg-only reads `.` as the whole tree even after a `cd` into a subfolder.
- repeat-error, and big-output for a tool other than REPL and Poll, add their note after the result reached the agent, so it shapes the next call, not the one that triggered it.
- big-output never deletes the files it saves in the temp folder, and they hold whatever the tool returned.
