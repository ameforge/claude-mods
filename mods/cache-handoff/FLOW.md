# cache-handoff flow

How the mod behaves across one idle gap on the main session, with `coldAction` at its default, `new`, and `warmHandoff` at its default, `off`. Times count from the end of the last turn and assume the 1h cache tier.

Status: 0.8.2 is implemented in `hooks/register.ts`, with the transcript naming in `hooks/naming.ts`, and passes its mock tests. The Haiku handoff and the held prompt have not run live yet.

Live checks:

- 2026-10-14, with a throwaway probe mod (since removed from the repo): `$.command.run` ran `/clear` and then `/rename` from a timer while the session was idle; the timer kept running under the new session id; `grep` was on PATH and read the old title; after `/clear` only the `SessionStart:clear` hooks ran, and the memory `session-start.js` did not; a cross-session peer message did not take the carried text.
- 2026-10-15, a real session on 0.4.0 (the [54m] fork, now `warmHandoff` on): the last turn ended about 11:10, the handoff was written at 12:04 ([54m]), `/clear` and `/rename` ran at 13:04 ([114m]), and the first prompt typed at 13:23 opened with the `<handoff>` block.

## Timeline

```
 [0m]      last turn ends            mod records the time, reads the cache tier, arms
                                     under 50k context tokens, /handoff off or 5m cache tier:
                                     sits out this gap, nothing at cold
 [<60m]    you type a prompt         the cache is warm: the prompt goes in as usual
 [60m+]    you type a prompt         cold (one TTL after the later of the last turn and the
                                     latest fork that read the cache): the prompt is dropped
                                     and held, and the Haiku handoff starts (below)
 [+secs]   handoff ready (new)       name: the typed name, else the note's Ticket: line, else the Jira key
                                     mentioned most (3 or more), else the old conversation's name
                                     /clear  ->  new conversation
                                     /rename "<name>_YYYYMMDD_HHMMSS" (an unnamed one is first named by /rename)
                                     (a stamp from an earlier handoff is replaced, not stacked)
                                     the held prompt is sent: <handoff> + resume line + your text, once
                                     only the system prompt, tools and handoff get cached;
                                     the old conversation stays whole for claude --resume
```

Nothing runs on a timer at cold. The mod waits for the person's prompt, so a conversation nobody comes back to costs nothing. With no timer at cold there is no reminder either: the status line that the handoff is being built is the first thing the person sees.

A `/clear` the person types ends the gap: its `session.end` (reason `clear`) disarms the mod and drops a handoff still waiting for the new conversation's first prompt, so the conversation after it starts unrelated, with no Haiku call. The mod's own `/clear` is told apart by the conversation it ends.

## The Haiku handoff

Two triggers start it, both only when no handoff is stored and `coldAction` is not `off`:

- A cold prompt in an open session: the person's first prompt (typed, or relayed by a plugin with `asUser`; not a slash command) after a watched gap has gone cold. No `session.start` fires here, so `prompt.submit` is the first chance.
- A cold resume: `session.start` with no stored handoff. Just after the hook returns, `rg -n -o` reads the newest main-thread reply's timestamp and context tokens (input + cache creation + cache read). No reply (a new session), one under one TTL old, or under 50k: stop.

```
 messages        $.session.messages() from the last compact summary on:
                 user and Claude text kept, each tool call and result on one line
 status line     building a handoff from the transcript
 Haiku           $.model.complete({model: "haiku", effort: "low", timeoutMs: 2 min})
                 with HANDOFF_PROMPT, whose first line is Ticket: KEY or Ticket: none
                 error, rejection, timeout or too long: notice, the session stays as it is
                 NO_HANDOFF: status cleared, nothing kept
                 a turn started meanwhile (a peer message, a background task): dropped
 store           saved as a normal handoff, then coldAction:
                 new: /clear, /rename, carried by the first prompt
                 notice: Run /handoff now to continue from it
 held prompts    returned in every case, after the switch when there is one
```

It uses `$.model.complete`, not `$.model.fork`, because a fork always runs on the session's model and would re-cache the whole transcript at that model's price.

### Holding prompts while Haiku writes

While the handoff is being written, `prompt.submit` answers every prompt from the person with `{drop}` and keeps its text. When Haiku is done, each held prompt is sent again with `$.prompt.submit` (`asUser`), the first carrying the handoff if there is one, so one Enter is enough. Claude Code puts each dropped prompt back in the box, a line below the ones before it (several queued during `/compact` land together), so once they are sent again the mod takes each one that still stands as whole lines out of the box and keeps anything typed since, and Enter pressed again on it while Haiku writes replaces the held copy instead of adding one. Only under `coldAction` `notice` with a handoff stored does a typed prompt stay in the box (put there with `$.prompt.fill` when it is missing, ahead of anything typed since), so the person can pick `/handoff now` over the old conversation. A typed prompt that had attachments stays in the box the same way under either `coldAction`, since they are not kept and a resend would go out without them; the person adds them again, and that Enter carries the handoff. Slash commands pass, so `/handoff`, `/clear` and `/exit` still work. A failing hook drops the prompt too while Haiku writes (its `.catch`), so no prompt ever reaches the old conversation in that window. Attachments are not kept, and the drop reason says so and that the prompt comes back to the box.

Why drop and refill rather than wait inside `prompt.submit`: a hook's 10 second budget stops only while the hook's own `$` calls run (`HookBudget`). Awaiting a Haiku call that another hook started is the hook's own time, so a reply slower than 10 seconds would make the hook absent and let the prompt through to the old conversation. This was read from the types, not checked live. Dropping also keeps `/clear` out of a `prompt.submit` in progress, which has not been checked as safe either.

## With warmHandoff on

The [54m] fork of versions before 0.7.0 comes back, and with it the timer at cold:

```
 [54m]     step 1: write             fork writes the handoff over the warm cache
                                     (it also refreshes the cache for another 1h)
                                     reply NO_HANDOFF: nothing saved, nothing at cold
 [114m]    step 2: apply (new)       /clear, /rename, as above, with no prompt needed
                                     notice: a reminder pinned under the prompt
```

Step 2 makes no model call: it opens a new conversation and puts the text step 1 already wrote in front of the first prompt there. Between [54m] and [114m] the cache is still warm, so coming back then continues the full conversation, and any new turn deletes the stored handoff. A gap the [54m] step did not cover (the machine slept through it) still gets the Haiku handoff at its first prompt.

Any fork that reads the warm cache refreshes it, such as a cache-keepalive refresh, so the mod hooks `model.fork` and moves cold to one TTL after the latest such fork, with either setting.

## Decision flow

```mermaid
flowchart TD
    A["[0m] main turn completes"] --> B{"Context under 50k tokens,<br/>/handoff off or 5m tier?"}
    B -- yes --> Z[Sit out this gap]
    B -- no --> C[Arm, record lastTurnEndAt]
    C --> W{warmHandoff?}
    W -- on --> H["[54m] model.fork writes the handoff,<br/>[114m] apply it or pin a reminder"]
    W -- off --> P{"The person's prompt:<br/>cold yet? one TTL after the later of<br/>the last turn and the latest fork"}
    P -- no --> T[Prompt goes in]
    P -- yes --> K{coldAction?}
    K -- off --> T
    K -- "new or notice" --> D[Drop and hold the prompt,<br/>Haiku writes the handoff]
    R["claude --resume: last reply<br/>one TTL old and 50k or more"] --> D
    D -- "error or NO_HANDOFF" --> F[Prompt sent, old conversation kept]
    D -- "handoff, new" --> N["/clear, /rename,<br/>held prompt sent with the handoff"]
    D -- "handoff, notice" --> O[Reminder, prompt back,<br/>/handoff now opens it]
    N --> A
    F --> A
    O --> A
    T --> A
```

## The /handoff command

| Command        | Effect                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------------- |
| `/handoff`     | Show the state. In a new conversation waiting for its first prompt, print the handoff that prompt will carry. |
| `/handoff off` | Disarm the mod for this session.                                                                              |
| `/handoff on`  | Arm it again from the next turn.                                                                              |
| `/handoff now` | Open the new conversation from the stored handoff right away.                                                 |

## Settings

| Name                     | Where               | Default | Purpose                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------ | ------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `coldAction`             | `/plugin configure` | `new`   | Once a cold conversation is used again: `new` opens a new conversation from the handoff, named `<old name>_YYYYMMDD_HHMMSS`, and leaves the old one whole for `claude --resume`; `notice` keeps the handoff and pins a reminder; `off` builds no Haiku handoff and does nothing at cold, though with `warmHandoff` on the [54m] handoff is still written and stays stored for `/handoff now` until the next turn. |
| `warmHandoff`            | `/plugin configure` | `off`   | `on` forks a handoff at [54m] and applies it at cold on a timer, as before 0.7.0.                                                                                                                                                                                                                                                                                                                                 |
| `CACHE_HANDOFF_TTL_MIN`  | environment         | 60      | Cache TTL in minutes, shortened for live tests.                                                                                                                                                                                                                                                                                                                                                                   |
| `CACHE_HANDOFF_LEAD_MIN` | environment         | 6       | Minutes before cold at which the `warmHandoff` fork runs.                                                                                                                                                                                                                                                                                                                                                         |

## What each step touches

| Step                                | Mod API                                                                              | External                                                                                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Arm and track idle                  | `turn.complete`, `turn.start` hooks, `$.clock.every`                                 | none                                                                                                                                                                      |
| Context threshold                   | `$.session.usage()`                                                                  | none                                                                                                                                                                      |
| Find cache tier                     | `$.process.run(['rg', '-n', '-o', ...])`, else `$.fs.read`                           | session transcript `.jsonl`, its path from `classic.Stop` or derived from the session root (not a shell `cd`) and session id under `CLAUDE_CONFIG_DIR` (else `~/.claude`) |
| Cold resume: last reply and context | `$.process.run(['rg', '-n', '-o', ...])`, else `$.fs.read`                           | session transcript `.jsonl`, the newest main-thread assistant row                                                                                                         |
| Cold prompt: hold and return        | `prompt.submit` hook (`{drop}`), `$.prompt.read`, `$.prompt.fill`, `$.prompt.submit` | none                                                                                                                                                                      |
| Haiku handoff                       | `$.session.messages()`, `$.model.complete` with `haiku`                              | none                                                                                                                                                                      |
| warmHandoff fork                    | `$.model.fork`                                                                       | none                                                                                                                                                                      |
| Keep handoff                        | `$.store`                                                                            | none, local to Claude Code                                                                                                                                                |
| Read old name                       | `$.process.run(['rg', ...])`, else `$.fs.read`                                       | transcript `custom-title` rows                                                                                                                                            |
| New conversation                    | `$.command.run` for `clear` and `rename`                                             | none                                                                                                                                                                      |
| Carry the handoff                   | `prompt.submit` hook, the person's prompts only                                      | none                                                                                                                                                                      |
| Command                             | `$.command.register`, `command.run` hook                                             | none                                                                                                                                                                      |
| A `/clear` the person types         | `session.end` hook                                                                   | none                                                                                                                                                                      |
| Reminder                            | `$.ui.status`                                                                        | none                                                                                                                                                                      |

## Limits

- The Haiku handoff relies on `$.session.messages()` holding the conversation, including on a resume once `session.start` has returned; this has not been checked live yet. If it is empty, the mod logs that and does nothing. `SessionStart` carries no transcript path, so the resume check derives it from the session root and id, as the tier read does.
- The rebuild finds the compaction by the summary message Claude Code writes after it (`This session is being continued from a previous conversation...`), since the messages carry no boundary flag.
- An `rg` output over 4 MiB is cut, so the newest reply may be missing from it; the resume check then does nothing.
- On a resume, a prompt sent in the moment between `session.start` and the start of the Haiku call (while `rg` reads the last reply) is not held.
- A held prompt keeps only its text; one with attachments waits in the box for them to be added again. A prompt sent again comes from cache-handoff, so a relaying plugin does not see it as its own. A prompt put back in the box and edited, but not sent, while Haiku writes stays there after the original is sent.
- A gap past the TTL that ended silently (sat out at [0m], a turn that never completed, or a turn not started by the person's prompt) gets one `$.ui.log` line with the reason at the next main turn's start, so the transcript shows why no handoff came.
- Runs only while Claude Code stays open; timers stop on exit. A stored handoff nobody comes back for is dropped after 7 days.
- With `warmHandoff` on: a prompt typed while the fork runs drops that handoff; if the 5m tier only shows in the transcript at [54m], the mod stops there, with no handoff and no reminder.
- The handoff is no longer sent to mcp-memory-service, so `session-start.js` and other providers (Codex, opencode, Gemini) do not see it.
- The new conversation starts without the old one's session state: its todo list, permissions granted during the session, and background tasks.
- Only the person's prompt takes the handoff: one typed in the composer, or one a plugin relays as their own words with `asUser` (such as a phone bridge). Messages from other sessions and other plugin prompts pass through unchanged.
- After the switch, the handoff is kept under the new conversation's id until its first prompt, so a Claude Code restarted in between shows it again and still carries it. The screen of a resumed conversation may not redraw the notice, so the status line names the handoff's date and time and points to `/handoff`, which prints it.
- If `/clear` is refused, the mod falls back to the notice, and the stored handoff waits for `/handoff now`. If only `/rename` is refused, the new conversation stays unnamed and the next prompt still carries the handoff.
