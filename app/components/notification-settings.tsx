import type { ReactNode } from "react";
import { toast } from "sonner";
import { usePush } from "~/components/push-state";
import { Card, CardContent, CardHeader } from "~/components/ui/card";
import { Label } from "~/components/ui/label";
import { Switch } from "~/components/ui/switch";
import { NOTIFICATION_SETTINGS_ID } from "~/lib/notifications/push";
import { cn } from "~/lib/utils";

/** The "Notifications" card, the only place to turn push off. */
export function NotificationSettings({ className }: { className?: string }) {
  return (
    <Card
      id={NOTIFICATION_SETTINGS_ID}
      className={cn("scroll-mt-6", className)}
    >
      <CardHeader>
        <h2 className="text-lg font-semibold">Notifications</h2>
      </CardHeader>
      <CardContent className="space-y-4">
        <BrowserPush />
        <p className="text-xs text-muted-foreground">
          Everything still appears under the bell when push is off. Emails about
          your refund requests are always sent.
        </p>
      </CardContent>
    </Card>
  );
}

/** The switch for this browser, or why there isn't one. */
function BrowserPush() {
  const push = usePush();
  if (!push) return null;

  switch (push.status) {
    case "ios-unsupported":
      return (
        <Explanation title="Push isn't available on iPhone or iPad yet">
          You can turn it on in a browser on a computer or an Android phone.
        </Explanation>
      );
    case "unsupported":
      return (
        <Explanation title="This browser doesn't support push">
          Try Chrome, Edge, Firefox or Safari on a computer, or a browser on an
          Android phone. A private window can also be the reason.
        </Explanation>
      );
    case "blocked":
      return (
        <Explanation title="Push is blocked in this browser">
          To use it, allow notifications for Cadence in your browser&apos;s site
          settings, then reload this page.
        </Explanation>
      );
    case "not-set-up":
      return (
        <Explanation title="Push isn't set up here">
          See &ldquo;Push&rdquo; in README.md.
        </Explanation>
      );
    case "failed":
      return (
        <Explanation title="Couldn't check push in this browser">
          Reload the page to try again.
        </Explanation>
      );
  }

  const { status, busy, turnOn, turnOff } = push;
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="space-y-1">
        <Label htmlFor="push">Push in this browser</Label>
        <p id="push-help" className="text-sm text-muted-foreground">
          Get told on this device, even when Cadence is closed.
        </p>
      </div>
      <Switch
        id="push"
        aria-describedby="push-help"
        checked={status === "on"}
        disabled={status === "checking" || busy}
        onCheckedChange={async (on) => {
          if (await (on ? turnOn() : turnOff())) return;
          toast.error(
            `Push couldn't be turned ${on ? "on" : "off"}. Try again.`
          );
        }}
      />
    </div>
  );
}

function Explanation({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div role="status" className="rounded-md border bg-muted/50 p-3 text-sm">
      <p className="font-medium">{title}</p>
      <p className="mt-1 text-muted-foreground">{children}</p>
    </div>
  );
}
