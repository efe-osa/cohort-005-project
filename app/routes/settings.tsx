import { useRef, useEffect } from "react";
import { useFetcher } from "react-router";
import { toast } from "sonner";
import { z } from "zod";
import type { Route } from "./+types/settings";
import { getCurrentUserId } from "~/lib/session";
import { parseFormData } from "~/lib/validation";
import { Card, CardContent, CardHeader } from "~/components/ui/card";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import { NotificationSettings } from "~/components/notification-settings";
import { PushOffer, usePushOffer } from "~/components/push-offer";
import { useLinkedElement } from "~/components/use-linked-element";
import {
  PushType,
  UserRole,
  RefundRequestStatus,
  RefundStatus,
  users,
} from "~/db/schema";
import { AlertTriangle } from "lucide-react";
import { data, isRouteErrorResponse, Link } from "react-router";
import { db } from "~/db";
import { eq } from "drizzle-orm";
import { isRefundRequestedLink, REFUND_REQUEST_PARAM } from "~/lib/refunds";
import { listBuyerRefundRequests } from "~/lib/refunds.server";
import { cn, formatPrice } from "~/lib/utils";
import { signInMessage } from "~/lib/sign-in-message";

type RefundRequest = ReturnType<
  typeof listBuyerRefundRequests
>["decided"][number];

const settingsSchema = z.object({
  name: z.string().trim().min(1, "Name cannot be empty."),
  bio: z.string().trim().optional(),
});

// See refundRequestLink. Coerced, so the parameter can be missing or nonsense.
const linkedRefundRequestSchema = z.coerce.number().int().positive();

/** The request a link asked for, or null if it isn't one of the Buyer's own. */
function findLinkedRefundRequestId(
  url: string,
  { open, decided }: ReturnType<typeof listBuyerRefundRequests>
) {
  const parsed = linkedRefundRequestSchema.safeParse(
    new URL(url).searchParams.get(REFUND_REQUEST_PARAM)
  );
  if (!parsed.success) return null;

  const linked = [...open, ...decided].find(({ id }) => id === parsed.data);
  return linked?.id ?? null;
}

export function meta() {
  return [
    { title: "Settings — Cadence" },
    { name: "description", content: "Edit your profile details" },
  ];
}

export async function loader({ request }: Route.LoaderArgs) {
  const currentUserId = await getCurrentUserId(request);

  if (!currentUserId) {
    throw data(signInMessage("to edit your details"), {
      status: 401,
    });
  }

  const currentUser = db
    .select()
    .from(users)
    .where(eq(users.id, currentUserId))
    .get();

  if (!currentUser) {
    throw data("User not found.", { status: 404 });
  }

  const refundRequests = listBuyerRefundRequests(currentUserId);

  return {
    user: {
      id: currentUser.id,
      name: currentUser.name,
      email: currentUser.email,
      bio: currentUser.bio,
      role: currentUser.role,
    },
    refundRequests,
    // The page can be opened again after the decision.
    justRequestedRefund:
      isRefundRequestedLink(request.url) && refundRequests.open.length > 0,
    linkedRefundRequestId: findLinkedRefundRequestId(
      request.url,
      refundRequests
    ),
  };
}

export async function action({ request }: Route.ActionArgs) {
  const currentUserId = await getCurrentUserId(request);

  if (!currentUserId) {
    throw data("You must be logged in.", { status: 401 });
  }

  const currentUser = db
    .select()
    .from(users)
    .where(eq(users.id, currentUserId))
    .get();
  if (!currentUser) {
    throw data("User not found.", { status: 404 });
  }

  const formData = await request.formData();
  const parsed = parseFormData(formData, settingsSchema);

  if (!parsed.success) {
    return data({ errors: parsed.errors }, { status: 400 });
  }

  const { name, bio } = parsed.data;

  db
    .update(users)
    .set({ name, email: currentUser.email, bio: bio || null })
    .where(eq(users.id, currentUser.id))
    .returning()
    .get();
  return { success: true };
}

export default function Settings({ loaderData }: Route.ComponentProps) {
  const { user, linkedRefundRequestId } = loaderData;
  const { open, decided } = loaderData.refundRequests;
  const isPushOffered =
    usePushOffer(({ type }) => type === PushType.RefundDecisions) &&
    loaderData.justRequestedRefund;
  const linkedElementId =
    linkedRefundRequestId === null
      ? null
      : refundRequestElementId(linkedRefundRequestId);
  // The page stays scrolled to where the course page was, so the offer could
  // be out of sight.
  useLinkedElement(isPushOffered ? PUSH_OFFER_ID : linkedElementId);
  const fetcher = useFetcher();
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data?.success) {
      toast.success("Profile updated successfully.");
    }
    if (fetcher.state === "idle" && fetcher.data?.errors) {
      const firstError = Object.values(fetcher.data.errors)[0] as string | undefined;
      if (firstError) toast.error(firstError);
    }
  }, [fetcher.state, fetcher.data]);

  return (
    <div className="mx-auto max-w-7xl p-6 lg:p-8">
      {/* Breadcrumb */}
      <nav className="mb-6 text-sm text-muted-foreground">
        <Link to="/" className="hover:text-foreground">
          Home
        </Link>
        <span className="mx-2">/</span>
        <span className="text-foreground">Settings</span>
      </nav>

      <div className="mb-8">
        <h1 className="text-3xl font-bold">Settings</h1>
        <p className="mt-1 text-muted-foreground">
          Update your profile details
        </p>
      </div>

      {isPushOffered && (
        <PushOffer
          id={PUSH_OFFER_ID}
          className="mb-8 max-w-md scroll-mt-6 rounded-md border bg-muted/50 p-3"
        >
          <p className="font-medium">
            Your refund request is with our team. Want to know when there&apos;s
            a decision?
          </p>
          <p className="mt-1 text-muted-foreground">
            Get told on this device, even when Cadence is closed.
          </p>
        </PushOffer>
      )}

      <Card className="max-w-md">
        <CardHeader>
          <h2 className="text-lg font-semibold">Profile</h2>
        </CardHeader>
        <CardContent>
          <fetcher.Form method="post" className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="name">Name</Label>
              <Input
                ref={nameInputRef}
                id="name"
                name="name"
                type="text"
                defaultValue={user.name}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                value={user.email}
                disabled
                className="text-muted-foreground"
              />
              <p className="text-xs text-muted-foreground">
                Email cannot be changed.
              </p>
            </div>
            {user.role === UserRole.Instructor && (
              <div className="space-y-2">
                <Label htmlFor="bio">Bio</Label>
                <Textarea
                  id="bio"
                  name="bio"
                  rows={4}
                  defaultValue={user.bio ?? ""}
                  placeholder="Tell students about yourself..."
                />
                <p className="text-xs text-muted-foreground">
                  Your bio is shown on your course pages.
                </p>
              </div>
            )}
            <Button
              type="submit"
              disabled={fetcher.state !== "idle"}
            >
              {fetcher.state !== "idle" ? "Saving..." : "Save Changes"}
            </Button>
          </fetcher.Form>
        </CardContent>
      </Card>

      <NotificationSettings className="mt-8 max-w-md" />

      {(open.length > 0 || decided.length > 0) && (
        <Card className="mt-8 max-w-md">
          <CardHeader>
            <h2 className="text-lg font-semibold">Refund Requests</h2>
            {open.length > 0 && (
              <p className="text-sm text-muted-foreground">
                {open.length === 1
                  ? "One refund request is waiting for our team to review it."
                  : `${open.length} refund requests are waiting for our team to review them.`}
              </p>
            )}
          </CardHeader>
          <CardContent className="space-y-4">
            {open.map((request) => (
              <RefundRequestItem key={request.id} request={request} />
            ))}
            {decided.length > 0 && (
              <>
                <h3 className="text-sm font-medium text-muted-foreground">
                  Past requests
                </h3>
                {decided.map((request) => (
                  <RefundRequestItem key={request.id} request={request} />
                ))}
              </>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

const statusBadges: Record<
  RefundRequestStatus,
  { label: string; className: string }
> = {
  [RefundRequestStatus.Open]: {
    label: "Open",
    className:
      "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300",
  },
  [RefundRequestStatus.Approved]: {
    label: "Approved",
    className:
      "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400",
  },
  [RefundRequestStatus.Declined]: {
    label: "Declined",
    className: "bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-300",
  },
};

function describeRefund(refund: { status: RefundStatus; amount: number }) {
  const amount = formatPrice(refund.amount);
  switch (refund.status) {
    case RefundStatus.Processing:
      return `We're processing your refund of ${amount}.`;
    case RefundStatus.Failed:
      return `Your refund of ${amount} is taking longer than expected. We're still working on it.`;
    case RefundStatus.Issued:
      return `Your refund of ${amount} has been sent.`;
  }
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

const PUSH_OFFER_ID = "push-offer";

function refundRequestElementId(requestId: number) {
  return `refund-request-${requestId}`;
}

function RefundRequestItem({ request }: { request: RefundRequest }) {
  const badge = statusBadges[request.status];

  return (
    <div
      id={refundRequestElementId(request.id)}
      className="scroll-mt-6 rounded-md border p-3"
    >
      <div className="flex items-start justify-between gap-3">
        <Link
          to={`/courses/${request.courseSlug}`}
          className="font-medium hover:underline"
        >
          {request.courseTitle}
        </Link>
        <span
          className={cn(
            "shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium",
            badge.className
          )}
        >
          {badge.label}
        </span>
      </div>
      {/* Near midnight, the server's time zone can give a different day. */}
      <p
        className="mt-1 text-sm text-muted-foreground"
        suppressHydrationWarning
      >
        {formatPrice(request.amountPaid)} · requested{" "}
        {formatDate(request.requestedAt)}
        {request.decidedAt &&
          ` · decided ${formatDate(request.decidedAt)}`}
      </p>
      {request.refund && (
        <p className="mt-2 text-sm">{describeRefund(request.refund)}</p>
      )}
      {request.declineReason && (
        <p className="mt-2 text-sm whitespace-pre-wrap break-words">
          <span className="font-medium">Why it was declined:</span>{" "}
          {request.declineReason}
        </p>
      )}
      <p className="mt-2 text-sm whitespace-pre-wrap break-words">
        <span className="font-medium">Your reason:</span> {request.reason}
      </p>
    </div>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let title = "Something went wrong";
  let message = "An unexpected error occurred.";

  if (isRouteErrorResponse(error)) {
    if (error.status === 401) {
      title = "Sign in required";
      message =
        typeof error.data === "string"
          ? error.data
          : signInMessage();
    } else if (error.status === 404) {
      title = "User not found";
      message =
        typeof error.data === "string" ? error.data : "User not found.";
    } else {
      title = `Error ${error.status}`;
      message =
        typeof error.data === "string" ? error.data : error.statusText;
    }
  }

  return (
    <div className="flex min-h-[50vh] items-center justify-center p-6">
      <div className="text-center">
        <AlertTriangle className="mx-auto mb-4 size-12 text-muted-foreground" />
        <h1 className="mb-2 text-2xl font-bold">{title}</h1>
        <p className="mb-6 text-muted-foreground">{message}</p>
        <div className="flex items-center justify-center gap-3">
          <Link to="/">
            <Button>Go Home</Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
