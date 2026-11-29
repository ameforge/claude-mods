# cache-handoff flow

How the mod behaves across one idle gap on the main session, with `coldAction` at its default, `new`. Times count from the end of the last turn and assume the 1h cache tier.

Status: 0.6.0 is implemented in `hooks/register.ts`, with the transcript naming in `hooks/naming.ts`, and passes its mock tests.

Live checks:

- 2026-10-14, with a throwaway probe mod (since removed from the repo): `$.command.run` ran `/clear` and then `/rename` from a timer while the session was idle; the timer kept running under the new session id; `grep` was on PATH and read the old title; after `/clear` only the `SessionStart:clear` hooks ran, and the memory `session-start.js` did not; a cross-session peer message did not take the carried text.
- 2026-10-15, a real session on 0.4.0: the last turn ended about 11:10, the handoff was written at 12:04 ([54m]), `/clear` and `/rename` ran at 13:04 ([114m]), and the first prompt typed at 13:23 opened with the `<handoff>` block. Every step of the timeline has now run live.

## Timeline

```
 [0m]      last turn ends            mod records the time, reads the cache tier, arms
                                     under 50k context tokens, /handoff off or 5m cache tier:
                                     sits out this gap, no handoff and no reminder
 [54m]     step 1: write             fork writes the handoff over the warm cache
                                     (the only model call; it also refreshes the cache
                                     for another 1h; the conversation is unchanged)
                                     reply NO_HANDOFF: nothing saved, nothing at cold
                                     otherwise: handoff saved to $.store under the session id
 [114m]    step 2: apply (new)       name: the Jira key mentioned most, else the old conversation's name
                                     /clear  ->  new conversation
                                     /rename "<name>_YYYYMMDD_HHMMSS" (an unnamed one is first named by /rename)
                                     (a stamp from an earlier handoff is replaced, not stacked)
                                     status line: new conversation from the handoff
 [later]   you type a prompt         prompt = <handoff> + resume line + your text, once
                                     stored handoff deleted
                                     only the system prompt, tools and handoff get cached;
                                     the old conversation stays whole for claude --resume
```

Any new turn in the old conversation before [114m] deletes the stored handoff, and the next idle gap starts over. That includes a turn started by a finished background task or a message from another session, not only a prompt you type.

## Cold resume with no handoff

A session closed before [54m] has no handoff. On `session.start`, when none is stored under the session id and `coldAction` is not `off`, the mod checks the transcript just after the hook returns:

```
 session.start   no stored handoff, coldAction new or notice
 rg -n -o        newest main-thread reply: its timestamp and context tokens
                 (input + cache creation + cache read)
                 no reply (a new session), under one TTL old, or under 50k: stop
 messages        $.session.messages() from the last compact summary on:
                 user and Claude text kept, each tool call and result on one line
 status line     building a handoff from the transcript
 Haiku           $.model.complete({model: "haiku", effort: "low"}) with HANDOFF_PROMPT
                 error, rejection or too long: notice, the session stays as it is
                 NO_HANDOFF: status cleared, nothing kept
                 a turn started meanwhile: dropped
 store           saved as a normal handoff, then coldAction:
                 new: /clear, /rename, carried by the first prompt (as at [114m])
                 notice: Run /handoff now to continue from it
```

It uses `$.model.complete`, not `$.model.fork`, because a fork always runs on the session's model and would re-cache the whole transcript at that model's price.

## Write once, apply later

The handoff is written once, at step 1, by a fork that reads the warm cache. Step 2 makes no model call: it opens a new conversation and puts the text step 1 already wrote in front of your first prompt there.

The two steps are apart on purpose. Between [54m] and [114m] the cache is still warm, so coming back then continues the full conversation at the cheap price with every detail kept. The mod switches to a new conversation only at cold, when continuing the old one would mean re-caching the whole transcript.

Any other fork that reads the warm cache refreshes it too, such as a cache-keepalive refresh, so the mod hooks `model.fork` and moves cold to one TTL after the latest such fork.

Nothing is lost by the switch: the old conversation is left as it was, and `claude --resume <old id>` opens it with every detail.

## Decision flow

```mermaid
flowchart TD
    A["[0m] main turn completes"] --> B{Context under 50k tokens<br/>or /handoff off?}
    B -- yes --> Z[Stay disarmed for this gap,<br/>nothing at cold]
    B -- no --> F{Cache tier of the last turn?}
    F -- 5m --> Z
    F -- 1h or unknown --> C[Arm, record lastTurnEndAt]
    C --> D{"Poll every 30s:<br/>idle [54m] or more?"}
    D -- no --> D
    D -- yes --> E["[54m] disarm,<br/>read the tier again"]
    E -- 5m --> Z
    E -- 1h or unknown --> H["[54m] step 1, write: model.fork writes handoff<br/>the only model call, refreshes cache at forkedAt"]
    H -- "fork not answered" --> K
    H --> I{Reply is NO_HANDOFF?}
    I -- yes --> Z2[Save nothing,<br/>do nothing at cold]
    I -- no --> J[Save handoff to $.store<br/>keyed by session id]
    K{"Cold yet?<br/>one TTL after the latest fork that read the cache,<br/>[60m] without one"}
    J --> K
    K -- no --> K
    K -- yes --> L{Cold: coldAction setting<br/>in /plugin configure}
    L -- coldAction = off --> Z3[Do nothing]
    L -- coldAction = notice --> N[Pin reminder under the prompt]
    L -- coldAction = new, default --> M{Handoff stored?}
    M -- no --> N
    M -- yes --> W["[114m] step 2, apply: read old name,<br/>/rename with no name if it has none,<br/>/clear to a new conversation,<br/>/rename to old name_YYYYMMDD_HHMMSS,<br/>replacing an earlier stamp"]
    W -- /clear refused --> N
    W -- "ok, or only /rename refused<br/>(stays unnamed)" --> X["[later] you type a prompt<br/>the handoff goes in front of it, once"]
    X --> Q[Delete stored handoff]
    Q --> A
    N --> S["[later] you type a prompt"]
    S --> T[turn.start clears the reminder<br/>and deletes any stored handoff]
    T --> A
```

## The /handoff command

| Command        | Effect                                                                                                                                                                           |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/handoff`     | Show the state. In a new conversation waiting for its first prompt, print the handoff that prompt will carry.                                                                    |
| `/handoff off` | Disarm the mod for this session.                                                                                                                                                 |
| `/handoff on`  | Arm it again from the next turn.                                                                                                                                                 |
| `/handoff now` | Open the new conversation from the stored handoff right away. This also covers a session resumed with `claude --resume` after Claude Code was closed before the cache went cold. |

## Settings

| Name                     | Where               | Default | Purpose                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------ | ------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `coldAction`             | `/plugin configure` | `new`   | When the cache goes cold: `new` opens a new conversation from the handoff, named `<old name>_YYYYMMDD_HHMMSS`, and leaves the old one whole for `claude --resume`; `notice` pins a reminder; `off` does nothing at cold and builds no handoff on a cold resume, though the [54m] handoff is still written (one model call) and stays stored for `/handoff now` until your next turn. |
| `CACHE_HANDOFF_TTL_MIN`  | environment         | 60      | Cache TTL in minutes, shortened for live tests.                                                                                                                                                                                                                                                                                                                                      |
| `CACHE_HANDOFF_LEAD_MIN` | environment         | 6       | Minutes before cold at which the handoff is written.                                                                                                                                                                                                                                                                                                                                 |

## What each step touches

| Step                                            | Mod API                                                    | External                                                                                                                                                                  |
| ----------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Arm and track idle                              | `turn.complete`, `turn.start` hooks, `$.clock.every`       | none                                                                                                                                                                      |
| Context threshold                               | `$.session.usage()`                                        | none                                                                                                                                                                      |
| Find cache tier, at turn end and again at [54m] | `$.process.run(['rg', '-n', '-o', ...])`, else `$.fs.read` | session transcript `.jsonl`, its path from `classic.Stop` or derived from the session root (not a shell `cd`) and session id under `CLAUDE_CONFIG_DIR` (else `~/.claude`) |
| Write handoff                                   | `$.model.fork`                                             | none                                                                                                                                                                      |
| Cold resume: last reply and its context         | `$.process.run(['rg', '-n', '-o', ...])`, else `$.fs.read` | session transcript `.jsonl`, the newest main-thread assistant row                                                                                                         |
| Cold resume: transcript text                    | `$.session.messages()`                                     | none                                                                                                                                                                      |
| Cold resume: write handoff                      | `$.model.complete` with `haiku`                            | none                                                                                                                                                                      |
| Keep handoff                                    | `$.store`                                                  | none, local to Claude Code                                                                                                                                                |
| Read old name                                   | `$.process.run(['rg', ...])`, else `$.fs.read`             | transcript `custom-title` rows                                                                                                                                            |
| New conversation                                | `$.command.run` for `clear` and `rename`                   | none                                                                                                                                                                      |
| Carry the handoff                               | `prompt.submit` hook, the person's prompts only            | none                                                                                                                                                                      |
| Command                                         | `$.command.register`, `command.run` hook                   | none                                                                                                                                                                      |
| Reminder                                        | `$.ui.status`                                              | none                                                                                                                                                                      |

## Limits

- Runs only while Claude Code stays open; timers stop on exit. A handoff stored before exit waits for `/handoff now` in the resumed session, and a stored handoff nobody comes back for is dropped after 7 days.
- If the machine sleeps through [54m] and wakes after the cache is cold, no handoff is written (the fork would re-cache the whole transcript); the cold notice comes alone.
- A prompt typed while the handoff fork runs drops that handoff, so the mod never clears a conversation the person is back in.
- If the 5m tier only shows in the transcript at [54m] (the turn ended before its cache write was saved), the mod stops there, with no handoff and no reminder.
- A gap past the TTL that ended silently (sat out at [0m], still armed because no poll ran, or a turn that never completed) gets one `$.ui.log` line with the reason at the next main turn's start, so the transcript shows why no handoff came. A gap the mod already reported (handoff, cold notice, or a log at [54m]) gets none.
- A cold resume rebuild relies on `$.session.messages()` holding the resumed conversation when `session.start` has returned; this has not been checked live yet. If it is empty, the mod logs that and does nothing. `SessionStart` carries no transcript path, so the rebuild derives it from the session root and id, as the tier read does.
- The rebuild finds the compaction by the summary message Claude Code writes after it (`This session is being continued from a previous conversation...`), since the messages carry no boundary flag.
- An `rg` output over 4 MiB is cut, so the newest reply may be missing from it; the rebuild then does nothing.
- The handoff is no longer sent to mcp-memory-service, so `session-start.js` and other providers (Codex, opencode, Gemini) do not see it.
- The new conversation starts without the old one's session state: its todo list, permissions granted during the session, and background tasks.
- Only the person's prompt takes the handoff: one typed in the composer, or one a plugin relays as their own words with `asUser` (such as a phone bridge). Messages from other sessions and other plugin prompts pass through unchanged.
- After the switch, the handoff is kept under the new conversation's id until its first prompt, so a Claude Code restarted in between shows it again and still carries it. The screen of a resumed conversation may not redraw the notice, so the status line names the handoff's date and time and points to `/handoff`, which prints it.
- If `/clear` is refused, the mod falls back to the notice, and the stored handoff waits for `/handoff now`. If only `/rename` is refused, the new conversation stays unnamed and your next prompt still carries the handoff.
