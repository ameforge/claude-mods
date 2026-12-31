import type {SessionAppendInput} from "claude-code";

// big-output: a tool result this long fills the context window and brings
// compaction sooner. A REPL or Poll result is shortened, its full text kept in
// a file; any other tool's gets a note on how to keep the next one short.
const BIG_OUTPUT = 20_000;
// What stays of a shortened result at each end.
const KEEP = 5_000;

type Block = SessionAppendInput["message"]["content"][number];
// Saves a result's full text and resolves to the file's path.
type Save = (name: string, text: string) => Promise<string>;

// A call made inside a REPL script returns to the script, not to the context.
export const fillsContext = (toolUseId: string, size: number) =>
  size > BIG_OUTPUT && !toolUseId.startsWith("repl_");

export const bigOutputNote = (size: number) =>
  `That tool result was ${size} characters, which fills the context window and brings compaction sooner. ` +
  "From now on keep large output in a REPL variable or a file and return only the part you need " +
  "(preview(), a match, a slice), or use the tool's own limit (offset and limit, head_limit, save_to, body_limit).";

// Half an emoji left at a cut makes the API refuse the request, so it goes too.
const shorten = (text: string, path: string) => {
  const head = text.slice(0, KEEP).replace(/\p{Cs}$/u, "");
  const tail = text.slice(-KEEP).replace(/^\p{Cs}/u, "");
  const cut = text.length - head.length - tail.length;
  return (
    `${head}\n\n[guards big-output cut ${cut} characters here. Full text: ${path} ` +
    `Search it with rg, or read it in slices under ${BIG_OUTPUT} characters.]\n\n${tail}`
  );
};

const shortenBlock = async (block: Block, save: Save): Promise<Block> => {
  if (block.type !== "tool_result") return block;
  const parts = (
    typeof block.content === "string"
      ? [{text: block.content, type: "text"}]
      : (block.content ?? [])
  ) as Block[];
  const text = parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");
  if (text.length <= BIG_OUTPUT) return block;
  const path = await save(String(block.tool_use_id), text);
  const media = parts.filter((part) => part.type !== "text");
  return {
    ...block,
    content: [{text: shorten(text, path), type: "text"}, ...media],
  };
};

export const shortenResults = (content: Block[], save: Save) =>
  Promise.all(content.map((block) => shortenBlock(block, save)));
