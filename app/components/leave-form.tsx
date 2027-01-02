import { useRef, type ComponentProps, type FormEvent } from "react";
import { Form, useSubmit } from "react-router";
import { leaveBrowser } from "~/lib/notifications/push-browser";

/**
 * A form that signs the person out, or someone else in over them. It stops their
 * push in this browser first, which takes at most a second. The server stops it
 * on its own side, and the next page finishes whatever fails here.
 */
export function LeaveForm({
  stays = false,
  ...props
}: ComponentProps<typeof Form> & {
  /** The same person will be signed in afterwards, so they keep push. */
  stays?: boolean;
}) {
  const submit = useSubmit();
  const leaving = useRef(false);

  async function leave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (leaving.current) return;
    const form = event.currentTarget;
    leaving.current = true;
    try {
      await leaveBrowser();
      await submit(form);
    } finally {
      leaving.current = false;
    }
  }

  return <Form {...props} onSubmit={stays ? undefined : leave} />;
}
