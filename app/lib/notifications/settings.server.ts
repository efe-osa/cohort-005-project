/** Which of these environment variables aren't set. */
export function missingSettings(names: readonly string[]) {
  return names.filter((name) => !process.env[name]);
}
