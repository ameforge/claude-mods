import type {SessionAppendInput} from "claude-code";

// big-output: a tool result this long fills the context window and brings
// compaction sooner, so the agent is told how to keep the next one short.
const BIG_OUTPUT = 20_000;

// A call made inside a REPL script returns to the script, not to the context.
export const fillsContext = (toolUseId: string, size: number) =>
  size > BIG_OUTPUT && !toolUseId.startsWith("repl_");

// The text length of the tool results in a conversation row.
export const resultSize = (content: SessionAppendInput["message"]["content"]) =>
  content
    .flatMap((block): (string | {text?: string})[] =>
      block.type === "tool_result"
        ? [(block.content ?? []) as string | {text?: string}[]].flat()
        : [],
    )
    .map((part) =>
      typeof part === "string" ? part.length : (part.text?.length ?? 0),
    )
    .reduce((sum, length) => sum + length, 0);

export const bigOutputNote = (size: number, name = "That tool result") =>
  `${name} was ${size} characters, which fills the context window and brings compaction sooner. ` +
  "From now on keep large output in a REPL variable or a file and return only the part you need " +
  "(preview(), a match, a slice), or use the tool's own limit (offset and limit, head_limit, save_to, body_limit).";
