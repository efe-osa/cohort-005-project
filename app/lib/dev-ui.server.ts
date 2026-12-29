import { db } from "~/db";
import { users } from "~/db/schema";
import { COUNTRIES, getCountryTierInfo } from "~/lib/ppp";
import { getDevCountry } from "~/lib/session";
import { signInMessage } from "~/lib/sign-in-message";

/**
 * What the DevUI panel needs, or null in production, where there is no panel
 * and the list of users must not reach the browser.
 */
export async function getDevUIData(request: Request) {
  if (!import.meta.env.DEV) return null;

  const devCountry = await getDevCountry(request);

  return {
    users: db
      .select({ id: users.id, name: users.name, role: users.role })
      .from(users)
      .all(),
    devCountry,
    countryTierInfo: getCountryTierInfo(devCountry),
    countries: COUNTRIES,
  };
}
