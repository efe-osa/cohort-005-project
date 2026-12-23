import { useState } from "react";
import { data, isRouteErrorResponse, Link, useFetcher } from "react-router";
import { AlertTriangle } from "lucide-react";
import { z } from "zod";
import type { Route } from "./+types/admin.refunds";
import { requirePlatformAdmin } from "~/lib/access.server";
import {
  approveRefundRequest,
  declineRefundRequest,
  listRefundRequests,
} from "~/lib/refunds.server";
import { parseFormData } from "~/lib/validation";
import { cn, formatPrice } from "~/lib/utils";
import { RefundRequestStatus } from "~/db/schema";
import { Button } from "~/components/ui/button";
import { Card, CardContent } from "~/components/ui/card";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";

const DECLINE_REASON_NEEDED = "Give the Buyer a reason for declining.";

const decisionSchema = z.discriminatedUnion("intent", [
  z.object({
    intent: z.literal("approve"),
    requestId: z.coerce.number().int(),
  }),
  z.object({
    intent: z.literal("decline"),
    requestId: z.coerce.number().int(),
    declineReason: z
      .string({ required_error: DECLINE_REASON_NEEDED })
      .trim()
      .min(1, DECLINE_REASON_NEEDED)
      .max(1000, "Please keep the reason under 1000 characters."),
  }),
]);

export function meta() {
  return [
    { title: "Refund Requests — Cadence" },
    { name: "description", content: "Review refund requests" },
  ];
}

export async function loader({ request }: Route.LoaderArgs) {
  const currentUserId = await requirePlatformAdmin(request);
  return { currentUserId, ...listRefundRequests() };
}

export async function action({ request }: Route.ActionArgs) {
  const adminId = await requirePlatformAdmin(request);

  const parsed = parseFormData(await request.formData(), decisionSchema);
  if (!parsed.success) {
    throw data(Object.values(parsed.errors)[0] ?? "Invalid decision.", {
      status: 400,
    });
  }

  if (parsed.data.intent === "approve") {
    approveRefundRequest(parsed.data.requestId, adminId);
  } else {
    declineRefundRequest(
      parsed.data.requestId,
      adminId,
      parsed.data.declineReason
    );
  }

  return { decision: parsed.data.intent };
}

type RefundRequest = Route.ComponentProps["loaderData"]["open"][number];

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function UsageFacts({ usage }: { usage: RefundRequest["usage"] }) {
  if (usage.kind === "team") {
    return (
      <Fact label="Team Licence seats">
        {usage.claimedSeats} of {usage.totalSeats} claimed
      </Fact>
    );
  }

  return (
    <>
      <Fact label="Lessons completed (current)">
        {usage.completedLessons} of {usage.totalLessons}
      </Fact>
      <Fact label="Watched (current)">
        {(usage.watchedSeconds / 3600).toFixed(1)} hours
      </Fact>
    </>
  );
}

function Fact({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium">{children}</dd>
    </div>
  );
}

function RequestCard({
  request,
  children,
}: {
  request: RefundRequest;
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="font-semibold">{request.buyerName}</h3>
            <p className="text-sm text-muted-foreground">
              {request.buyerEmail}
            </p>
          </div>
          <p className="text-sm text-muted-foreground">
            Requested {formatDate(request.requestedAt)}
          </p>
        </div>

        <dl className="grid grid-cols-2 gap-4 md:grid-cols-5">
          <Fact label="Course">
            <Link
              to={`/courses/${request.courseSlug}`}
              className="hover:underline"
            >
              {request.courseTitle}
            </Link>
          </Fact>
          <Fact label="Purchased">{formatDate(request.purchasedAt)}</Fact>
          <Fact label="Amount paid">{formatPrice(request.amountPaid)}</Fact>
          <UsageFacts usage={request.usage} />
        </dl>

        <blockquote className="border-l-2 pl-3 text-sm whitespace-pre-wrap break-words">
          {request.reason}
        </blockquote>

        {children}
      </CardContent>
    </Card>
  );
}

function DecisionForm({ request }: { request: RefundRequest }) {
  const fetcher = useFetcher();
  const [step, setStep] = useState<"choose" | "approve" | "decline">("choose");
  const [declineReason, setDeclineReason] = useState("");
  const isSubmitting = fetcher.state !== "idle";
  const { usage } = request;
  const hasClaimedSeat = usage.kind === "team" && usage.claimedSeats > 0;

  if (step === "choose") {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={hasClaimedSeat}
          onClick={() => setStep("approve")}
        >
          Approve
        </Button>
        <Button size="sm" variant="outline" onClick={() => setStep("decline")}>
          Decline
        </Button>
        {hasClaimedSeat && (
          <p className="text-sm text-muted-foreground">
            A seat has been claimed, so this can only be declined.
          </p>
        )}
      </div>
    );
  }

  return (
    <fetcher.Form method="post" className="space-y-3 rounded-md border p-3">
      <input type="hidden" name="intent" value={step} />
      <input type="hidden" name="requestId" value={request.id} />

      {step === "approve" ? (
        <p className="text-sm">
          This creates a refund of {formatPrice(request.amountPaid)} and{" "}
          {usage.kind === "team"
            ? "removes the unclaimed seats"
            : `ends ${request.buyerName}'s access to the course`}
          . It cannot be undone.
        </p>
      ) : (
        <div className="space-y-2">
          <Label htmlFor={`decline-reason-${request.id}`}>
            Reason for declining
          </Label>
          <Textarea
            id={`decline-reason-${request.id}`}
            name="declineReason"
            rows={3}
            maxLength={1000}
            required
            value={declineReason}
            onChange={(event) => setDeclineReason(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {request.buyerName} will see this in their email. Declining cannot
            be undone.
          </p>
        </div>
      )}

      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          variant={step === "decline" ? "destructive" : "default"}
          disabled={
            isSubmitting || (step === "decline" && !declineReason.trim())
          }
        >
          {step === "approve" ? "Approve request" : "Decline request"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={isSubmitting}
          onClick={() => setStep("choose")}
        >
          Back
        </Button>
      </div>
    </fetcher.Form>
  );
}

function Decision({ request }: { request: RefundRequest }) {
  const approved = request.status === RefundRequestStatus.Approved;

  return (
    <div className="space-y-1 border-t pt-3 text-sm">
      <p>
        <span
          className={cn(
            "mr-2 rounded-full px-2.5 py-0.5 text-xs font-medium",
            approved
              ? "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400"
              : "bg-gray-100 text-gray-800 dark:bg-gray-900/30 dark:text-gray-400"
          )}
        >
          {approved ? "Approved" : "Declined"}
        </span>
        <span className="text-muted-foreground">
          by {request.decidedByName}
          {request.decidedAt && ` on ${formatDate(request.decidedAt)}`}
        </span>
      </p>
      {request.refund && (
        <p>
          Refund of {formatPrice(request.refund.amount)}:{" "}
          <span className="capitalize">{request.refund.status}</span>
        </p>
      )}
      {request.declineReason && (
        <p className="whitespace-pre-wrap break-words">
          Reason given: {request.declineReason}
        </p>
      )}
    </div>
  );
}

export default function AdminRefunds({ loaderData }: Route.ComponentProps) {
  const { currentUserId, open, decided } = loaderData;

  return (
    <div className="mx-auto max-w-7xl p-6 lg:p-8">
      <nav className="mb-6 text-sm text-muted-foreground">
        <Link to="/" className="hover:text-foreground">
          Home
        </Link>
        <span className="mx-2">/</span>
        <span className="text-foreground">Refund Requests</span>
      </nav>

      <div className="mb-8">
        <h1 className="text-3xl font-bold">Refund Requests</h1>
        <p className="mt-1 text-muted-foreground">
          Review each request and approve or decline it. Every decision is
          final.
        </p>
      </div>

      <section className="space-y-4">
        <h2 className="text-lg font-semibold">Open ({open.length})</h2>
        {open.length === 0 && (
          <p className="text-muted-foreground">
            No refund requests are waiting for review.
          </p>
        )}
        {open.map((request) => (
          <RequestCard key={request.id} request={request}>
            {request.buyerId === currentUserId ? (
              <p className="text-sm text-muted-foreground">
                This is your own request, so another Platform Admin has to
                decide it.
              </p>
            ) : (
              <DecisionForm request={request} />
            )}
          </RequestCard>
        ))}
      </section>

      {decided.length > 0 && (
        <section className="mt-10 space-y-4">
          <h2 className="text-lg font-semibold">History ({decided.length})</h2>
          {decided.map((request) => (
            <RequestCard key={request.id} request={request}>
              <Decision request={request} />
            </RequestCard>
          ))}
        </section>
      )}
    </div>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let title = "Something went wrong";
  let message = "An unexpected error occurred while loading refund requests.";
  // A refused decision (409, or 400) leaves the screen itself usable.
  let canGoBack = false;

  if (isRouteErrorResponse(error)) {
    if (error.status === 401) {
      title = "Sign in required";
    } else if (error.status === 403) {
      title = "Access denied";
    } else {
      title = "That decision was not made";
      canGoBack = true;
    }
    message = typeof error.data === "string" ? error.data : error.statusText;
  }

  return (
    <div className="flex min-h-[50vh] items-center justify-center p-6">
      <div className="text-center">
        <AlertTriangle className="mx-auto mb-4 size-12 text-muted-foreground" />
        <h1 className="mb-2 text-2xl font-bold">{title}</h1>
        <p className="mb-6 text-muted-foreground">{message}</p>
        <Button asChild>
          {canGoBack ? (
            <Link to="/admin/refunds">Back to Refund Requests</Link>
          ) : (
            <Link to="/">Go Home</Link>
          )}
        </Button>
      </div>
    </div>
  );
}
