import * as pushRoute from "~/routes/api.push";
import type { useFakePush } from "./fake-push";
import { initOf, responseOf, routeArgs } from "./routes";

type Browser = ReturnType<ReturnType<typeof useFakePush>["newBrowser"]>;

/** Posts to the push route, and keeps the cookie it gives back. */
export async function postPush(
  browser: Browser,
  userId: number | null,
  form: Record<string, string>
) {
  const result: unknown = await pushRoute
    .action(
      await routeArgs({
        pattern: "/api/push",
        params: {},
        userId,
        form,
        cookie: browser.cookie,
      })
    )
    .catch((thrown: unknown) => thrown);
  const cookie = new Headers(initOf(result)?.headers).get("Set-Cookie");
  if (cookie) browser.cookie = cookie.split(";")[0];
  return responseOf(Promise.resolve(result));
}

export function turnPushOn(browser: Browser, userId: number | null) {
  return postPush(browser, userId, {
    intent: "turn-on",
    ...browser.subscription,
  });
}

/** For a post that only sets a test up: throws if the push route refuses it. */
export async function accepted(post: ReturnType<typeof postPush>) {
  const answer = await post;
  if (answer.status !== 200) {
    throw new Error(`/api/push refused the post: ${JSON.stringify(answer)}`);
  }
  return answer;
}
