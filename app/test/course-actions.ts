import * as manageCoursesRoute from "~/routes/admin.courses";
import * as manageUsersRoute from "~/routes/admin.users";
import * as purchaseRoute from "~/routes/courses.$slug.purchase";
import * as courseEditorRoute from "~/routes/instructor.$courseId";
import * as redeemRoute from "~/routes/redeem.$code";
import * as teamRoute from "~/routes/team";
import { testCourse } from "./people";
import { initOf, responseOf, routeArgs } from "./routes";

// What people do with the test course and with each other's roles, through the
// routes they do it with.

export async function editCourseStatus(userId: number, status: string) {
  return responseOf(
    courseEditorRoute.action(
      await routeArgs({
        pattern: "/instructor/:courseId",
        params: { courseId: String(testCourse().id) },
        userId,
        form: { intent: "update-status", status },
      })
    )
  );
}

export async function manageCourseStatus(userId: number, status: string) {
  return responseOf(
    manageCoursesRoute.action(
      await routeArgs({
        pattern: "/admin/courses",
        params: {},
        userId,
        form: {
          intent: "update-status",
          courseId: String(testCourse().id),
          status,
        },
      })
    )
  );
}

/** As a Platform Admin sees it. */
export async function courseStatus(adminId: number) {
  const { courses } = await manageCoursesRoute.loader(
    await routeArgs({ pattern: "/admin/courses", params: {}, userId: adminId })
  );
  return courses.find(({ id }) => id === testCourse().id)?.status;
}

export async function changeRole(
  byUserId: number,
  userId: number,
  role: string
) {
  return responseOf(
    manageUsersRoute.action(
      await routeArgs({
        pattern: "/admin/users",
        params: {},
        userId: byUserId,
        form: { intent: "update-role", userId: String(userId), role },
      })
    )
  );
}

/** As a Platform Admin sees it. */
export async function roleOf(adminId: number, userId: number) {
  const { users } = await manageUsersRoute.loader(
    await routeArgs({ pattern: "/admin/users", params: {}, userId: adminId })
  );
  return users.find(({ id }) => id === userId)?.role;
}

/** The Seats on someone's Team page. Throws if the page refuses them. */
export async function seatsOf(buyerId: number) {
  const page = await teamRoute.loader(
    await routeArgs({ pattern: "/team", params: {}, userId: buyerId })
  );
  return page.couponRows;
}

/** Buys a Team Licence and gives back the codes of its Seats. */
export async function buySeats(buyerId: number, quantity: number) {
  // The Team page refuses someone who has no team until they buy one.
  const seatsBefore = await seatsOf(buyerId).catch((thrown: unknown) => {
    if (initOf(thrown)?.status === 403) return [];
    throw thrown;
  });
  const before = seatsBefore.map(({ code }) => code);
  await responseOf(
    purchaseRoute.action(
      await routeArgs({
        pattern: "/courses/:slug/purchase",
        params: { slug: testCourse().slug },
        userId: buyerId,
        country: "US",
        form: { intent: "confirm-team-purchase", quantity: String(quantity) },
      })
    )
  );
  const after = (await seatsOf(buyerId)).map(({ code }) => code);
  return after.filter((code) => !before.includes(code));
}

export async function claimSeat(code: string, userId: number, country = "US") {
  return responseOf(
    redeemRoute.action(
      await routeArgs({
        pattern: "/redeem/:code",
        params: { code },
        userId,
        country,
        form: { intent: "confirm-redeem" },
      })
    )
  );
}
