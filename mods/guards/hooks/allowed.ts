// A command the person already allowed in the repo's permission rules runs
// without a guard's own Run or Cancel dialog, the way Claude Code itself skips
// its prompt for it.

import {calls, gitCalls, runs} from "./command-line";
import {stepFor} from "./git-preview";
import {maskQuoted} from "./rg-only";

export const SETTINGS_FILES = ["settings.json", "settings.local.json"];

// The guards a repo switches off with "<guard>": "off". Claude Code ignores
// pluginConfigs in a repo's .claude settings, so the mod reads it from
// settings.local.json, which is never committed.
export const repoOff = (text: string) => {
  try {
    const options: unknown =
      JSON.parse(text).pluginConfigs?.["guards@amemods"]?.options;
    if (typeof options !== "object" || options === null) return [];
    return Object.entries(options)
      .filter(([, value]) => value === "off")
      .map(([name]) => name);
  } catch {
    return [];
  }
};

const escapeRegex = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// `git add:*` is a prefix; `*` anywhere else matches any text.
const ruleRegex = (rule: string) =>
  new RegExp(
    rule.endsWith(":*")
      ? `^${escapeRegex(rule.slice(0, -2))}(?:\\s[\\s\\S]*)?$`
      : `^${rule.split("*").map(escapeRegex).join("[\\s\\S]*")}$`,
  );

// The allow rules for a tool across the settings texts; a bare `Bash` allows all.
export const allowRules = (texts: readonly string[], tool: string) =>
  texts.flatMap((text) => {
    try {
      const allow: unknown = JSON.parse(text).permissions?.allow;
      if (!Array.isArray(allow)) return [];
      return allow.flatMap((rule) => {
        if (rule === tool) return [/[\s\S]*/];
        const m = new RegExp(`^${tool}\\(([\\s\\S]*)\\)$`).exec(String(rule));
        return m?.[1] ? [ruleRegex(m[1])] : [];
      });
    } catch {
      return [];
    }
  });

// Forms that hide which repo a git call runs in: only a rule for the whole line counts.
const UNSURE =
  /\bGIT_(?:DIR|WORK_TREE)\b|--(?:git-dir|work-tree)\b|\bpopd\b|(?:^|[;&|\n])\s*\(/;

// The calls in a command line that an asking guard can stop on, written without
// their cd or git -C, each with the folder it runs in (undefined for the cwd).
export const askingCalls = (command: string) => {
  if (UNSURE.test(command)) return [];
  // A quoted $( ) throws the masking off, so such a line is split as it stands.
  const masked = /\$\(|`/.test(command) ? command : maskQuoted(command);
  return [
    ...gitCalls(masked)
      .filter(
        ({args, sub}) =>
          ["add", "commit", "push"].includes(sub) || stepFor(sub, args),
      )
      .map(({args, dir, sub}) => ({
        dir,
        text: ["git", sub, ...args].join(" "),
      })),
    ...calls(masked)
      .filter((call) => runs(call, "gh", "pr", "create"))
      .map(({dir, words}) => ({
        dir,
        text: words.slice(words.indexOf("gh")).join(" "),
      })),
  ];
};

// Every part of a command line (split on && || ; | and newlines, quoted text
// set aside) matches an allow rule.
export const isAllowed = (command: string, rules: readonly RegExp[]) => {
  const parts = command
    .replace(/(["'])(?:\\.|(?!\1)[\s\S])*\1/g, "''")
    .split(/&&|\|\||[;|\n]/)
    .map((part) => part.trim())
    .filter(Boolean);
  return (
    parts.length > 0 &&
    parts.every((part) => rules.some((rule) => rule.test(part)))
  );
};
