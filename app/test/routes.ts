import { RouterContextProvider } from "react-router";
import { setCurrentUserId, setDevCountry } from "~/lib/session";

const ORIGIN = "http://localhost";

function cookieFrom(setCookie: string) {
  return setCookie.split(";")[0];
}

/**
 * The arguments React Router gives a loader or an action, for a request from
 * the given user. Pass `search` for a query string, `form` to make it a POST,
 * `country` to choose where the user is, and `inApp` for a request made by moving
 * around the app rather than by loading a page. `cookie` is anything else the
 * browser holds, as "name=value".
 */
export async function routeArgs<
  Pattern extends string,
  Params extends Record<string, string>,
>(input: {
  pattern: Pattern;
  params: Params;
  userId: number | null;
  search?: string;
  form?: Record<string, string>;
  country?: string;
  inApp?: boolean;
  cookie?: string;
}) {
  const path = input.pattern.replace(
    /:(\w+)/g,
    (_, name: string) => input.params[name] ?? ""
  );
  const url = new URL(path, ORIGIN);
  url.search = input.search ?? "";

  const headers = new Headers();
  if (input.userId !== null) {
    headers.set(
      "Cookie",
      cookieFrom(await setCurrentUserId(new Request(url), input.userId))
    );
  }
  if (input.country) {
    headers.set(
      "Cookie",
      cookieFrom(
        await setDevCountry(new Request(url, { headers }), input.country)
      )
    );
  }

  if (input.cookie) {
    const cookies = [headers.get("Cookie"), input.cookie];
    headers.set("Cookie", cookies.filter(Boolean).join("; "));
  }

  // React Router normalises `url` but passes the request as it came.
  const requestUrl = new URL(url);
  if (input.inApp) requestUrl.pathname += ".data";

  const request = input.form
    ? new Request(requestUrl, {
        method: "POST",
        headers,
        body: new URLSearchParams(input.form),
      })
    : new Request(requestUrl, { headers });

  return {
    request,
    url,
    pattern: input.pattern,
    params: input.params,
    context: new RouterContextProvider(),
  };
}

/** The status and headers given to `data()`. Undefined for anything else. */
export function initOf(value: unknown) {
  return typeof value === "object" && value !== null && "init" in value
    ? (value.init as ResponseInit | null)
    : undefined;
}

/**
 * The status and body of a response that a loader or an action throws or
 * returns, whether it came from `data()` or `redirect()`.
 */
export async function responseOf(result: Promise<unknown>) {
  const value: unknown = await result.catch((thrown: unknown) => thrown);

  if (value instanceof Response) {
    return { status: value.status, location: value.headers.get("Location") };
  }
  if (value instanceof Error) throw value;
  if (typeof value === "object" && value !== null && "data" in value) {
    const init = initOf(value);
    if (init !== undefined) {
      return { status: init?.status ?? 200, body: value.data };
    }
  }
  return { status: 200, body: value };
}
