import { data } from "react-router";

// Any address that has no page. Without this route the root loader wouldn't run
// there, and push needs to know who is signed in on every page.

export function loader() {
  throw data("Not Found", { status: 404 });
}

export default function NotFound() {
  return null;
}
