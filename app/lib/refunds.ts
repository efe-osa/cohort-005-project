/** The search parameter in Settings that names a Refund Request. */
export const REFUND_REQUEST_PARAM = "refund";

const REQUESTED_PARAM = "requested";

/** Where a Buyer goes when they have just made a Refund Request. */
export const REFUND_REQUESTED_LINK = `/settings?${REQUESTED_PARAM}=refund`;

export function isRefundRequestedLink(url: string) {
  return new URL(url).searchParams.get(REQUESTED_PARAM) === "refund";
}

/**
 * The path that opens Settings at one of the Buyer's own Refund Requests. For
 * anyone else, or if it's gone, Settings opens as usual.
 *
 * A search parameter rather than a hash, for the same reason as `commentLink`.
 */
export function refundRequestLink(requestId: number) {
  return `/settings?${REFUND_REQUEST_PARAM}=${requestId}`;
}
