// big-output: a tool result this long fills the context window and brings
// compaction sooner, so the agent is told how to keep the next one short.
export const BIG_OUTPUT = 20_000;

export const bigOutputNote = (size: number) =>
  `That tool result was ${size} characters, which fills the context window and brings compaction sooner. ` +
  "From now on keep large output in a REPL variable or a file and return only the part you need " +
  "(preview(), a match, a slice), or use the tool's own limit (offset and limit, head_limit, save_to, body_limit).";
