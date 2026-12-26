// repeat-error: the same failure a second time means the fix is not working,
// so the agent is told to change approach or ask instead of trying it a third time.
export const REPEAT_NOTE =
  "This exact error has now come back more than once, so the current fix is not working. " +
  "Change the approach, or stop and ask the user when none is left; do not run the same fix again. " +
  "A deliberate wait, such as polling until a device is approved, may go on.";

// A failed command that printed nothing leaves only its exit code, which does
// not tell one error from another.
export const namesError = (text: string) =>
  !/^\s*(?:Exit code \d+)?\s*(?:\(\w+ returned no output\))?\s*$/.test(
    text.replace(/<\/?tool_use_error>/g, ""),
  );

// Digits and spacing are evened out, so a new line number or timestamp is the same error.
// The file and the end count too: "File does not exist" names no file, and failed test runs open alike.
export const errorKey = (tool: string, text: string, file: string) => {
  const even = text.replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
  return [tool, file, even.slice(0, 300), even.slice(-300)].join(" ");
};
