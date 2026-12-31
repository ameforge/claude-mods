# goal-ideas

`/goal` keeps Claude working until a condition is met, but a condition such as "finish the ticket" can loop without end when part of the ticket waits for someone else. This mod reads the conversation and proposes conditions that Claude can meet.

## Use

1. Work as usual until the conversation holds the task: the ticket, the plan or the code.
2. Run `/goal-ideas`. Up to three goals appear, from the next step to the whole ticket, each with the steps it leaves out.
3. Pick one. It goes in the prompt box as `/goal ...`, and nothing runs yet.
4. Edit it if needed, then press Enter to set it.

Text typed under Other is used as the goal. When only one goal fits, it goes straight in the box. When the box already holds a draft, Claude Code asks you to send, clear or stash it (ctrl+s) before you can pick; with a single goal, the draft stays and the goal is printed for you to copy.

## What a proposed goal holds

- A measurable end state that Claude can reach alone.
- The proof to print in the conversation, since the model that judges a goal runs no command and opens no file.
- The limits the conversation sets.
- Two stops: when everything left waits for you or someone else, or after 20 turns.

Steps that need your approval, another person or a later date are listed as outside the goal. Commit and push are among them, unless you or the project's instructions let Claude do them without asking.

## Known limits

- Only the conversation is read, not Jira or files. Have Claude read the ticket first.
- With no finished turn yet, such as in a new session or after `/clear`, the command stops with one line.
- Each run is one model call over the whole conversation. It reads the prompt cache, so it is cheap while the cache is warm; after the cache expires the conversation is billed in full.
