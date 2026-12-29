import type { ReactNode } from "react";
import { toast } from "sonner";
import { usePush } from "~/components/push-state";
import { Button } from "~/components/ui/button";
import { PUSH_HELP, type PushChoice } from "~/lib/notifications/push";
import { cn } from "~/lib/utils";

/**
 * Whether to offer push now: it's possible here, it's off, they haven't turned
 * it down, and at least one of the types the offer is about is on.
 */
export function usePushOffer(isAbout: (choice: PushChoice) => boolean) {
  const push = usePush();
  return (
    push !== null &&
    push.canOffer &&
    push.choices.some((choice) => choice.on && isAbout(choice))
  );
}

/** The offer as a box on a page. Render it only while `usePushOffer` allows. */
export function PushOfferBox({
  id,
  question,
  className,
}: {
  id?: string;
  question: string;
  className?: string;
}) {
  return (
    <PushOffer
      id={id}
      className={cn("rounded-md border bg-muted/50 p-3", className)}
    >
      <p className="font-medium">{question}</p>
      <p className="mt-1 text-muted-foreground">{PUSH_HELP}</p>
    </PushOffer>
  );
}

/** Render it only while `usePushOffer` allows. */
export function PushOffer({
  id,
  children,
  className,
}: {
  id?: string;
  /** What push would tell them. */
  children: ReactNode;
  className?: string;
}) {
  const push = usePush();
  if (!push) return null;

  async function turnOn() {
    const status = await push?.turnOn();
    if (status === "on") toast.success("Push is on in this browser.");
    if (status === "unsupported") {
      toast.error("This browser doesn't support push.");
    }
    if (status === "failed") {
      toast.error("Push couldn't be turned on. Try again.");
    }
  }

  return (
    <section
      id={id}
      aria-label="Turn on push?"
      className={cn("text-sm", className)}
    >
      {children}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" className="max-md:h-11" onClick={turnOn}>
          Turn on push
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="max-md:h-11"
          onClick={() => void push.notNow()}
        >
          Not now
        </Button>
      </div>
    </section>
  );
}
