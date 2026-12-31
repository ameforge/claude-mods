# cache-handoff

A Claude Code mod that saves you from paying to re-cache a long conversation after you step away.

Claude Code keeps your conversation in a prompt cache for about an hour. If you come back after the cache has expired, your next prompt sends the whole transcript again at the full price. When you return to a conversation whose cache has gone cold, cache-handoff has Haiku write a short handoff note from the transcript and opens a fresh conversation that starts from that note.

## How it works

Times count from the end of your last turn, on the usual 1 hour cache.

| When                      | What happens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 min                     | Your turn ends. The mod starts watching, but only if the conversation holds 50k context tokens or more. Smaller ones are cheap to re-cache, so it leaves them alone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Under 60 min              | The cache is still warm. Come back now and you simply continue the full conversation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| After 60 min, your prompt | The cache is cold, so the mod holds your first prompt and asks Haiku for a handoff note (goal, progress, decisions, files, next step) from the transcript. The mod adds Claude's last answer to it word for word, so a short reply such as "ok to 2" still makes sense in the new conversation. A line under the prompt says it is building one, which takes a few seconds. If the work is finished, Haiku says so and your prompt is simply sent to the old conversation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Once the note is written  | The name is the last one you typed with `/rename`. Without one, it is the ticket on the note's first line, `Ticket: KEY`, which asks for the ticket the session works on now, a subtask over its parent, when the conversation names that key at least once. Without it, it is the Jira key the conversation mentions most, at least 3 times, counting your prompts, Claude's replies and tool results but not instructions like `CLAUDE.md` or the git branch name. A key inside a longer word (`62T8-2Tj`, `a-zA-Z0-9`), a placeholder like `PROJ-1` or `ABC-202`, and a test case id like `AP-03`, since a Jira number never starts with 0, do not count; `Ticket: none` skips the count. Next comes the conversation's stamped name, unless it is a key the conversation no longer names, and with no name the mod first runs `/rename` with no name so Claude Code picks one. Then it runs `/clear` and renames the new conversation to `<name>_YYYYMMDD_HHMMSS`. A stamp left by an earlier handoff is replaced, so `task_20261015_150400` becomes `task_20261015_170432`, not a longer chain. A name you typed is kept as it is, so `spec-1-integration` stays `spec-1-integration_20261116_134638`. |
| Then                      | The handoff note is shown on the new conversation's screen, and your held prompt goes out with the handoff note in front of it, once, with no second Enter.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Haiku reads only the part after the last compaction: your prompts and Claude's replies in full, and each tool call with its result cut to one line. You pay for a handoff only on the conversations you actually come back to, at Haiku's price, instead of re-caching the whole transcript.

The same happens when you reopen a conversation with `claude --resume <id>` after Claude Code was closed: if its last reply is more than an hour old and held 50k context tokens or more, Haiku writes the handoff as soon as it opens, and anything you send meanwhile is held the same way.

While Haiku writes, every prompt you send is held, so none of it reaches the old conversation. Once Haiku is done, each held prompt is sent again on its own, typed or relayed by a plugin as your own words, such as a message from your phone. Slash commands are not held. If Haiku fails, or the transcript is too long for it, a notice says so, your prompt is sent, and the conversation stays as it is.

With cache-keepalive installed, each refresh it makes keeps the cache warm for another hour, so the cold time moves to one hour after its last refresh.

Your old conversation is never changed. The carried handoff ends with the command to reopen it in full: `claude --resume <old id>`, with `--dangerously-skip-permissions` added when the session is bypassing permissions.

On the 5 minute cache tier the mod does nothing for that conversation.

Left unset, Claude Code picks the tier itself: 1 hour on a subscription within its usage limits, 5 minutes on an API key, Bedrock, Vertex or Foundry. To keep the 1 hour tier, and with it the handoff, add `"promptCacheTtl": "1h"` to your `settings.json` (or set `CLAUDE_CODE_PROMPT_CACHE_TTL=1h`). A 1 hour cache write costs more than a 5 minute one, so this is your call.

## Install

```
/plugin marketplace add ameforge/claude-mods
/plugin install cache-handoff@amemods
```

This needs a Claude Code build that supports mods (hooks modules loaded from `hooks/hooks.json`).

## Use

The mod runs on its own. The `/handoff` command controls it for the current session:

| Command        | Effect                                                                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/handoff`     | Show whether it is armed and whether a handoff is stored. In a new conversation waiting for its first prompt, print the handoff that prompt will carry. |
| `/handoff off` | Stop watching this session.                                                                                                                             |
| `/handoff on`  | Start watching again from the next turn.                                                                                                                |
| `/handoff now` | Open the new conversation from the stored handoff right away, for example one kept with `coldAction` at `notice`.                                       |

If another plugin already owns `/handoff`, the command registers as `/cache-handoff` instead and takes the same arguments.

To stamp a name on a conversation yourself, the way a handoff does, install the `rename-jira-stamp` mod and run `/rename-jira-stamp [name]`. `/handoff rename` was removed in 0.5.0.

## Settings

Set these in `/plugin configure`.

`coldAction`, once a cold conversation is used again:

| Value           | What happens                                                                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new` (default) | Open a new conversation from the handoff, as described above.                                                                                           |
| `notice`        | Keep the handoff and show a reminder under the prompt; your prompt comes back to the box, and `/handoff now` opens the new conversation if you want it. |
| `off`           | Build no handoff from the transcript, and do nothing at cold.                                                                                           |

`warmHandoff`, off by default. Set it to `on` to also write the handoff about 54 minutes after your last turn, while the cache is still warm, as versions before 0.7.0 did. The session's own model writes it over the warm cache, which also keeps the cache warm for another hour, so cold comes at 114 minutes. Then, without waiting for a prompt, the mod opens the new conversation from it (`coldAction` at `new`) or pins a reminder (`notice`). It costs one model call on every long idle gap, including the many conversations you never come back to.

To try the whole cycle in a few minutes, shorten the timings before starting Claude Code:

```powershell
$env:CACHE_HANDOFF_TTL_MIN = 3; $env:CACHE_HANDOFF_LEAD_MIN = 1; claude
```

```bash
CACHE_HANDOFF_TTL_MIN=3 CACHE_HANDOFF_LEAD_MIN=1 claude
```

## Good to know

- A handoff costs one Haiku call over the filtered transcript, only when you come back to a cold conversation.
- A prompt held while Haiku writes leaves the box when you press Enter, as any prompt does, and is sent again on its own once the handoff is ready, so you do not need to send it again. Its images and files are saved to your temp folder, and the prompt that is sent again names each one by its path for Claude to read. If one cannot be saved, as on a Claude Code too old to let the mod read it, the prompt comes back to the box once the handoff is ready. Its `[Image #N]` tag is only text by then, so the mod refuses to send it until you delete the tag and paste the image again.
- Only your own prompt takes the handoff: one you type, or one a plugin relays as your words with `asUser`, such as a message from your phone. Messages from other sessions and other plugin prompts pass through unchanged. If one of those starts a turn while Haiku writes, the old conversation is cached again anyway, so the handoff is dropped.
- A `/clear` you type yourself starts an unrelated conversation: the mod stops watching the old one's idle gap, writes no handoff, and drops one still waiting for the first prompt.
- A `/compact` you type on a cold conversation would read the whole transcript again at full price, so the mod skips it and has Haiku write the handoff instead, as your next prompt would have. Text after `/compact` is not passed on. A `/compact` typed while Haiku writes is skipped the same way. If Haiku fails or finds the work finished, nothing replaces the skipped compaction, so type `/compact` again and it runs. A `/compact` that does run, on a warm cache, ends the idle gap, so your next prompt goes to the compacted conversation with no handoff. So does a compaction a plugin starts, except on Team, Enterprise and managed machines, where `cc-plugin-sec-default` keeps the mod from seeing it.
- The new conversation does not inherit the old one's todo list, permissions granted during that session, or background tasks.
- A handoff kept with `coldAction` at `notice` is dropped after 7 days if nobody comes back for it. If Claude Code restarts after the switch but before your first prompt, the new conversation shows the handoff again and your first prompt still carries it.
- The handoff is kept in the mod's own local storage inside Claude Code. Apart from the Haiku call, nothing is sent anywhere else.
- When you come back after the cache went cold and the mod wrote nothing and said nothing, it adds one dim line to the conversation saying why, such as `cache-handoff: 180 minute idle gap, no handoff: context 20k tokens, under 50k`. The model does not see it.
- The mod reads the session transcript with `rg` (ripgrep) to find the cache tier, the last reply, the conversation name and its ticket, on Windows, macOS and Linux alike. Without `rg` on PATH it reads the whole file instead, which works only up to 4 MiB.
