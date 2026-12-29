/** Safe to log: an error's own message can repeat what was sent or saved. */
export function errorName(error: unknown) {
  return error instanceof Error ? error.name : "unknown error";
}
