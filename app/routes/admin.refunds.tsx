import { Fragment, useEffect, useState } from "react";
import { data, isRouteErrorResponse, Link, useFetcher } from "react-router";
import { AlertTriangle, ChevronDown } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";
import type { Route } from "./+types/admin.refunds";
import { requirePlatformAdmin } from "~/lib/access.server";
import {
  approveRefundRequest,
  declineRefundRequest,
  listRefundRequests,
  USAGE_LIMITS,
} from "~/lib/refunds.server";
import { parseFormData } from "~/lib/validation";
import { cn, formatPrice, formatRelativeTime } from "~/lib/utils";
import { RefundRequestStatus } from "~/db/schema";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Card, CardContent } from "~/components/ui/card";
import { Label } from "~/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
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
  return { currentUserId, limits: USAGE_LIMITS, ...listRefundRequests() };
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

type LoaderData = Route.ComponentProps["loaderData"];
type RefundRequest = LoaderData["open"][number];
type Limits = LoaderData["limits"];
type DecisionIntent = "approve" | "decline";

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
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

/** How close one measure is to its limit. A full bar is at the limit. */
function LimitBar({
  label,
  value,
  limit,
  shareOfLimit,
}: {
  label: string;
  value: string;
  limit: string;
  shareOfLimit: number;
}) {
  const reached = shareOfLimit >= 1;

  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>
        <span className="text-sm font-medium">{value}</span>
        <div className="my-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
          <div
            className={cn(
              "h-full rounded-full",
              reached ? "bg-amber-500" : "bg-primary"
            )}
            style={{ width: `${Math.min(shareOfLimit, 1) * 100}%` }}
          />
        </div>
        <span
          className={cn(
            "text-xs",
            reached
              ? "font-medium text-amber-700 dark:text-amber-400"
              : "text-muted-foreground"
          )}
        >
          {reached ? `Reached the limit: ${limit}` : `Limit: ${limit}`}
        </span>
      </dd>
    </div>
  );
}

function UsageFacts({
  usage,
  limits,
}: {
  usage: RefundRequest["usage"];
  limits: Limits;
}) {
  if (usage.kind === "team") {
    return (
      <Fact label="Team Licence seats">
        {usage.claimedSeats} of {usage.totalSeats} claimed
      </Fact>
    );
  }

  const completedShare =
    usage.totalLessons > 0 ? usage.completedLessons / usage.totalLessons : 0;

  return (
    <>
      <LimitBar
        label="Lessons completed (current)"
        value={`${usage.completedLessons} of ${usage.totalLessons}`}
        limit={`${limits.completedShare * 100}% of lessons`}
        shareOfLimit={completedShare / limits.completedShare}
      />
      <LimitBar
        label="Watched (current)"
        value={`${(usage.watchedSeconds / 3600).toFixed(1)} hours`}
        limit={`${limits.watchedSeconds / 3600} hours`}
        shareOfLimit={usage.watchedSeconds / limits.watchedSeconds}
      />
    </>
  );
}

function Reason({ children }: { children: string }) {
  return (
    <blockquote className="border-l-2 pl-3 text-sm whitespace-pre-wrap break-words">
      {children}
    </blockquote>
  );
}

/** Shown while an email about the request hasn't reached the Buyer. */
function UndeliveredEmail({
  emails,
}: {
  emails: RefundRequest["undeliveredEmails"];
}) {
  if (emails.length === 0) return null;
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium whitespace-nowrap text-amber-700 dark:text-amber-400">
      <AlertTriangle className="size-3.5" aria-hidden />
      Email not delivered
    </span>
  );
}

function OpenRequestCard({
  request,
  limits,
  isOwn,
  onDecide,
}: {
  request: RefundRequest;
  limits: Limits;
  isOwn: boolean;
  onDecide: (intent: DecisionIntent) => void;
}) {
  const { usage } = request;
  const hasClaimedSeat = usage.kind === "team" && usage.claimedSeats > 0;

  return (
    <Card>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-semibold">{request.buyerName}</h2>
            <p className="text-sm text-muted-foreground">
              {request.buyerEmail}
            </p>
            <UndeliveredEmail emails={request.undeliveredEmails} />
          </div>
          <p
            className="text-sm text-muted-foreground"
            title={formatDate(request.requestedAt)}
            suppressHydrationWarning
          >
            Requested {formatRelativeTime(request.requestedAt)}
          </p>
        </div>

        <Reason>{request.reason}</Reason>

        <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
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
          <UsageFacts usage={usage} limits={limits} />
        </dl>

        <div className="flex flex-wrap items-center gap-2 border-t pt-4">
          {isOwn ? (
            <p className="text-sm text-muted-foreground">
              This is your own request, so another Platform Admin has to decide
              it.
            </p>
          ) : (
            <>
              <Button
                size="sm"
                disabled={hasClaimedSeat}
                onClick={() => onDecide("approve")}
              >
                Approve
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => onDecide("decline")}
              >
                Decline
              </Button>
              {hasClaimedSeat && (
                <p className="text-sm text-muted-foreground">
                  A seat has been claimed, so this can only be declined.
                </p>
              )}
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function approvalConsequences(request: RefundRequest): string[] {
  const { usage } = request;
  const refund = `A refund of ${formatPrice(request.amountPaid)} is created, in Processing.`;
  if (usage.kind === "team") {
    return [
      refund,
      `All ${usage.totalSeats} unclaimed seats are removed, and their codes stop working.`,
      `Anything else ${request.buyerName} bought for this course is unaffected.`,
    ];
  }
  return [
    refund,
    `${request.buyerName} loses access to the course right away. Their progress is kept.`,
    `If ${request.buyerName} buys this course for themselves again, it can't be refunded.`,
  ];
}

function DecisionDialog({
  request,
  intent,
  onClose,
}: {
  request: RefundRequest;
  intent: DecisionIntent;
  onClose: () => void;
}) {
  const fetcher = useFetcher<typeof action>();
  const [declineReason, setDeclineReason] = useState("");
  const isSubmitting = fetcher.state !== "idle";
  const isApproval = intent === "approve";

  useEffect(() => {
    if (fetcher.state !== "idle" || !fetcher.data) return;
    toast.success(
      `${request.buyerName}'s request was ${isApproval ? "approved" : "declined"}. They'll see the decision in their Notifications.`
    );
    onClose();
  }, [fetcher.state, fetcher.data, request.buyerName, isApproval, onClose]);

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !isSubmitting) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogTitle>
          {isApproval ? "Approve" : "Decline"} {request.buyerName}&apos;s
          request?
        </AlertDialogTitle>
        <AlertDialogDescription>
          {request.courseTitle}, {formatPrice(request.amountPaid)}. This
          decision is final.
        </AlertDialogDescription>

        <fetcher.Form method="post" className="space-y-4">
          <input type="hidden" name="intent" value={intent} />
          <input type="hidden" name="requestId" value={request.id} />

          {isApproval ? (
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {approvalConsequences(request).map((consequence) => (
                <li key={consequence}>{consequence}</li>
              ))}
            </ul>
          ) : (
            <div className="space-y-2">
              <Label htmlFor="decline-reason">Reason for declining</Label>
              <Textarea
                id="decline-reason"
                name="declineReason"
                rows={4}
                maxLength={1000}
                required
                value={declineReason}
                onChange={(event) => setDeclineReason(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                {request.buyerName} will see this with the decision. They keep
                what they bought.
              </p>
            </div>
          )}

          <div className="flex justify-end gap-2">
            <AlertDialogCancel asChild>
              <Button type="button" variant="outline" disabled={isSubmitting}>
                Cancel
              </Button>
            </AlertDialogCancel>
            <Button
              type="submit"
              variant={isApproval ? "default" : "destructive"}
              disabled={isSubmitting || (!isApproval && !declineReason.trim())}
            >
              {isSubmitting
                ? "Saving..."
                : isApproval
                  ? "Approve request"
                  : "Decline request"}
            </Button>
          </div>
        </fetcher.Form>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function StatusBadge({ status }: { status: RefundRequest["status"] }) {
  const approved = status === RefundRequestStatus.Approved;
  return (
    <span
      className={cn(
        "rounded-full px-2.5 py-0.5 text-xs font-medium",
        approved
          ? "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400"
          : "bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-300"
      )}
    >
      {approved ? "Approved" : "Declined"}
    </span>
  );
}

function HistoryDetails({
  request,
  limits,
}: {
  request: RefundRequest;
  limits: Limits;
}) {
  return (
    <div className="space-y-4">
      <Reason>{request.reason}</Reason>
      {request.declineReason && (
        <p className="text-sm whitespace-pre-wrap break-words">
          <span className="font-medium">Reason for declining:</span>{" "}
          {request.declineReason}
        </p>
      )}
      <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <Fact label="Purchased">{formatDate(request.purchasedAt)}</Fact>
        <Fact label="Requested">{formatDate(request.requestedAt)}</Fact>
        <Fact label="Decided by">{request.decidedByName}</Fact>
        <UsageFacts usage={request.usage} limits={limits} />
      </dl>
    </div>
  );
}

function HistoryTable({
  requests,
  limits,
}: {
  requests: RefundRequest[];
  limits: Limits;
}) {
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const headings = ["Buyer", "Course", "Amount paid", "Outcome", "Decided"];

  return (
    <Card className="overflow-hidden py-0">
      <CardContent className="overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-muted/50">
              {headings.map((heading) => (
                <th
                  key={heading}
                  className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-muted-foreground"
                >
                  {heading}
                </th>
              ))}
              <th className="w-10">
                <span className="sr-only">Details</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {requests.map((request) => {
              const isExpanded = request.id === expandedId;
              const detailsId = `refund-request-${request.id}`;
              return (
                <Fragment key={request.id}>
                  <tr className="border-b last:border-0">
                    <td className="px-4 py-3 font-medium">
                      <div>{request.buyerName}</div>
                      <UndeliveredEmail emails={request.undeliveredEmails} />
                    </td>
                    <td className="px-4 py-3">{request.courseTitle}</td>
                    <td className="px-4 py-3">
                      {formatPrice(request.amountPaid)}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <StatusBadge status={request.status} />
                      {request.refund && (
                        <span className="ml-2 text-xs text-muted-foreground">
                          Refund{" "}
                          <span className="capitalize">
                            {request.refund.status}
                          </span>
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-muted-foreground">
                      {request.decidedAt && formatDate(request.decidedAt)}
                    </td>
                    <td className="pr-2">
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-expanded={isExpanded}
                        aria-controls={detailsId}
                        aria-label={`Details of ${request.buyerName}'s request`}
                        onClick={() =>
                          setExpandedId(isExpanded ? null : request.id)
                        }
                      >
                        <ChevronDown
                          className={cn(
                            "transition-transform",
                            isExpanded && "rotate-180"
                          )}
                        />
                      </Button>
                    </td>
                  </tr>
                  <tr
                    id={detailsId}
                    hidden={!isExpanded}
                    className="border-b bg-muted/30 last:border-0"
                  >
                    <td colSpan={headings.length + 1} className="p-4">
                      <HistoryDetails request={request} limits={limits} />
                    </td>
                  </tr>
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

export default function AdminRefunds({ loaderData }: Route.ComponentProps) {
  const { currentUserId, limits, open, decided } = loaderData;
  const [deciding, setDeciding] = useState<{
    request: RefundRequest;
    intent: DecisionIntent;
  } | null>(null);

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

      <Tabs defaultValue="open" className="gap-4">
        <TabsList>
          <TabsTrigger value="open">Open ({open.length})</TabsTrigger>
          <TabsTrigger value="history">History ({decided.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="open" className="space-y-4">
          {open.length === 0 && (
            <p className="py-8 text-center text-muted-foreground">
              No refund requests are waiting for review.
            </p>
          )}
          {open.map((request) => (
            <OpenRequestCard
              key={request.id}
              request={request}
              limits={limits}
              isOwn={request.buyerId === currentUserId}
              onDecide={(intent) => setDeciding({ request, intent })}
            />
          ))}
        </TabsContent>

        <TabsContent value="history">
          {decided.length === 0 ? (
            <p className="py-8 text-center text-muted-foreground">
              No refund requests have been decided yet.
            </p>
          ) : (
            <HistoryTable requests={decided} limits={limits} />
          )}
        </TabsContent>
      </Tabs>

      {deciding && (
        <DecisionDialog
          request={deciding.request}
          intent={deciding.intent}
          onClose={() => setDeciding(null)}
        />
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
