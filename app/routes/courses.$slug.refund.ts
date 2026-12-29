import { data, redirect } from "react-router";
import { z } from "zod";
import type { Route } from "./+types/courses.$slug.refund";
import { getCurrentUserId } from "~/lib/session";
import { db } from "~/db";
import { courses, purchases, users } from "~/db/schema";
import { and, eq } from "drizzle-orm";
import { REFUND_REQUESTED_LINK } from "~/lib/refunds";
import { makeRefundRequest } from "~/lib/refunds.server";
import { parseFormData, parseParams } from "~/lib/validation";

const refundParamsSchema = z.object({
  slug: z.string().min(1),
});

const refundActionSchema = z.object({
  purchaseId: z.coerce
    .number({ invalid_type_error: "Choose which purchase you want refunded." })
    .int()
    .positive(),
  reason: z
    .string()
    .trim()
    .min(10, "Tell us a little more about why you want a refund.")
    .max(1000, "Please keep your reason under 1000 characters."),
});

function getCourseBySlug(slug: string) {
  return db.select().from(courses).where(eq(courses.slug, slug)).get();
}

function getBuyersPurchase(
  purchaseId: number,
  buyerId: number,
  courseId: number
) {
  return db
    .select()
    .from(purchases)
    .where(
      and(
        eq(purchases.id, purchaseId),
        eq(purchases.userId, buyerId),
        eq(purchases.courseId, courseId)
      )
    )
    .get();
}

export async function action({ params, request }: Route.ActionArgs) {
  const currentUserId = await getCurrentUserId(request);

  if (!currentUserId) {
    throw data("You must be logged in to request a refund.", { status: 401 });
  }

  const { slug } = parseParams(params, refundParamsSchema);
  const course = getCourseBySlug(slug);

  if (!course) {
    throw data("Course not found", { status: 404 });
  }

  const buyer = db
    .select()
    .from(users)
    .where(eq(users.id, currentUserId))
    .get();

  if (!buyer) {
    throw data("User not found", { status: 404 });
  }

  const formData = await request.formData();
  const parsed = parseFormData(formData, refundActionSchema);

  if (!parsed.success) {
    return data({ errors: parsed.errors }, { status: 400 });
  }

  const purchase = getBuyersPurchase(
    parsed.data.purchaseId,
    currentUserId,
    course.id
  );

  if (!purchase) {
    throw data("Purchase not found", { status: 404 });
  }

  makeRefundRequest(purchase, buyer, course, parsed.data.reason);

  return redirect(REFUND_REQUESTED_LINK);
}
