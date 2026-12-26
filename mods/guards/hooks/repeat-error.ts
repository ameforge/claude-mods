// repeat-error: the same failure a second time means the fix is not working,
// so the agent is told to change approach or ask instead of trying it a third time.
export const REPEAT_NOTE =
  "This exact error has now come back more than once, so the current fix is not working. " +
  "Change the approach, or stop and ask the user when none is left; do not run the same fix again. " +
  "A deliberate wait, such as polling until a device is approved, may go on.";

// A failed command that printed nothing leaves only its exit code, which does
// not tell one error from another.
export const namesError = (text: string) =>
  !/^\s*(?:Exit code \d+)?\s*(?:\(\w+ returned no output\))?\s*$/.test(text);

// Digits and spacing are evened out, so a new line number or timestamp is the same error.
export const errorKey = (tool: string, text: string) =>
  `${tool} ${text.replace(/\d+/g, "#").replace(/\s+/g, " ").trim().slice(0, 300)}`;
