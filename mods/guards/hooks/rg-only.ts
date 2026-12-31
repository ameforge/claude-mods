// rg-only: recursive grep is single-threaded and walks ignored and binary
// files, so a recursive grep over the whole tree is pointed to rg. One aimed at
// named subfolders or files, grep on one file and grep in a pipe are left alone.
import {resolveDir} from "./command-line";

const RECURSIVE_SHORT = /^-[a-zA-Z]*[rR][a-zA-Z]*$/;
const RECURSIVE_LONG = /^--(dereference-)?recursive$/;
const GREP_CMD = /^(?:sudo\s+|command\s+)?[ef]?grep(?:\s+(.*))?$/;
// Flags whose value is the next word (-e PATTERN, -A 3), and those that give the pattern.
const VALUE_SHORT = /^-[a-zA-Z]*[efmABCdD]$/;
const VALUE_LONG =
  /^--(?:regexp|file|max-count|after-context|before-context|context|include|exclude|exclude-dir|exclude-from|label|binary-files|devices|directories)$/;
const PATTERN_FLAG = /^-[a-zA-Z]*[ef]|^--(?:regexp|file)(?:=|$)/;
// A target as wide as the tree: the working folder, a parent, home or a drive root.
const WIDE = /^(?:\.{1,2}|~|\*|\$HOME|[a-zA-Z]:)?[\\/]?\*?$/;
const RG_BYPASS = "# allow-grep-r";
export const RG_REASON =
  "Recursive grep over the whole tree is blocked: use `rg -n <pattern> [path]` (multithreaded, much faster), " +
  "the built-in Grep tool, or name the subfolders or files to search. rg skips gitignored and hidden files by default; " +
  "add -u (ignored), -uu (+hidden) or -uuu (+binary) when the target may be excluded. " +
  `If grep -r is truly required, append \`${RG_BYPASS}\` to the command.`;

const isRecursiveFlag = (token: string) =>
  RECURSIVE_SHORT.test(token) || RECURSIVE_LONG.test(token);

const words = (args: string) =>
  (args.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) ?? []).map((word) =>
    word.replace(/"([^"]*)"|'([^']*)'/g, "$1$2"),
  );

// The paths a grep searches: its operands after the pattern.
const targets = (tokens: string[]) => {
  const operands: string[] = [];
  let hasPattern = false;
  let isValue = false;
  for (const [i, token] of tokens.entries()) {
    if (isValue) {
      isValue = false;
      continue;
    }
    if (token === "--") {
      operands.push(...tokens.slice(i + 1));
      break;
    }
    if (!token.startsWith("-") || token === "-") {
      operands.push(token);
      continue;
    }
    if (PATTERN_FLAG.test(token)) hasPattern = true;
    isValue = VALUE_SHORT.test(token) || VALUE_LONG.test(token);
  }
  return hasPattern ? operands : operands.slice(1);
};

// A quoted pattern may hold | ; or &, which end no command; a quoted $( ) does run one.
const QUOTED = /'[^']*'|"(?:\\.|(?!\$\(|`)[^"\\])*"/g;
export const maskQuoted = (command: string) =>
  command.replace(QUOTED, (quoted) => quoted.replace(/[;&|\n]/g, " "));

const plainPath = (path: string) =>
  path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

const isWide = (target: string, cwd?: string) =>
  WIDE.test(target) ||
  (cwd !== undefined && plainPath(resolveDir(target, cwd)) === plainPath(cwd));

const isRecursiveSegment = (segment: string, cwd?: string) => {
  const args = segment.trim().replace(/\)+$/, "").match(GREP_CMD)?.[1];
  if (!args) return false;
  const tokens = words(args);
  const end = tokens.indexOf("--");
  if (!(end === -1 ? tokens : tokens.slice(0, end)).some(isRecursiveFlag))
    return false;
  const paths = targets(tokens);
  return paths.length === 0 || paths.some((path) => isWide(path, cwd));
};

export const isRecursiveGrep = (command: string, cwd?: string) =>
  !command.includes(RG_BYPASS) &&
  maskQuoted(command)
    .split(/[;&|\n]|\$\(|`/)
    .some((segment) => isRecursiveSegment(segment, cwd));
