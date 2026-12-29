/**
 * What to tell someone who isn't signed in. In development people pick a user
 * from the DevUI panel, which doesn't exist in production.
 *
 * `purpose` finishes the sentence, as in "to view your courses".
 */
export function signInMessage(purpose?: string) {
  if (import.meta.env.DEV) {
    return purpose
      ? `Select a user from the DevUI panel ${purpose}.`
      : "Select a user from the DevUI panel.";
  }
  return `Log in ${purpose ?? "to continue"}.`;
}
