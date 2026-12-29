import { data } from "react-router";

/**
 * Throws 404 in production, for routes that exist only in development.
 */
export function requireDevelopment() {
  if (!import.meta.env.DEV) throw data("Not found", { status: 404 });
}
