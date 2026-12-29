import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import { responseOf, routeArgs } from "~/test/routes";
import * as switchUserRoute from "./api.switch-user";
import * as setCountryRoute from "./api.set-dev-country";
import * as homeRoute from "./home";
import * as layoutRoute from "./layout.app";
import * as dashboardRoute from "./dashboard";
import { requireUserId } from "~/lib/access.server";
import { resolveCountry } from "~/lib/country.server";

const current = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("~/db", () => ({
  get db() {
    return current.db;
  },
}));

let base: ReturnType<typeof seedBaseData>;

beforeEach(() => {
  const testDb = createTestDb();
  current.db = testDb;
  base = seedBaseData(testDb);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function inProduction() {
  vi.stubEnv("DEV", false);
  vi.stubEnv("PROD", true);
}

async function switchUser() {
  return responseOf(
    switchUserRoute.action(
      await routeArgs({
        pattern: "/api/switch-user",
        params: {},
        userId: null,
        form: { userId: String(base.instructor.id) },
      })
    )
  );
}

async function switchCountry() {
  return responseOf(
    setCountryRoute.action(
      await routeArgs({
        pattern: "/api/set-dev-country",
        params: {},
        userId: base.user.id,
        form: { country: "IN" },
      })
    )
  );
}

describe("switching user and country", () => {
  it("works in development", async () => {
    expect(await switchUser()).toEqual({ status: 302, location: "/" });
    expect(await switchCountry()).toEqual({ status: 302, location: "/" });
  });

  it("is refused in production, even when sent directly", async () => {
    inProduction();
    expect(await switchUser()).toMatchObject({ status: 404 });
    expect(await switchCountry()).toMatchObject({ status: 404 });
  });
});

describe("the pages that carry the panel", () => {
  async function pages() {
    const home = await homeRoute.loader(
      await routeArgs({ pattern: "/", params: {}, userId: base.user.id })
    );
    const layout = await layoutRoute.loader(
      await routeArgs({ pattern: "/courses", params: {}, userId: base.user.id })
    );
    return [home, layout];
  }

  it("list every user in development", async () => {
    for (const page of await pages()) {
      expect(page.devUI?.users.map((user) => user.name)).toEqual([
        "Test User",
        "Test Instructor",
      ]);
      expect(page.currentUser?.name).toBe("Test User");
    }
  });

  it("send no list of users in production", async () => {
    inProduction();
    for (const page of await pages()) {
      expect(page.devUI).toBeNull();
      expect(page).not.toHaveProperty("users");
      expect(page.currentUser?.name).toBe("Test User");
    }
  });
});

describe("a country chosen in the panel", () => {
  async function countryOf() {
    const { request } = await routeArgs({
      pattern: "/courses",
      params: {},
      userId: base.user.id,
      country: "IN",
    });
    request.headers.set("CF-IPCountry", "BR");
    return resolveCountry(request);
  }

  it("counts in development", async () => {
    expect(await countryOf()).toBe("IN");
  });

  it("is ignored in production, even if a cookie still holds it", async () => {
    inProduction();
    expect(await countryOf()).toBe("BR");
  });
});

describe("being signed out", () => {
  async function messages() {
    const args = await routeArgs({
      pattern: "/dashboard",
      params: {},
      userId: null,
    });
    return [
      await responseOf(dashboardRoute.loader(args)),
      await responseOf(requireUserId(args.request)),
    ];
  }

  it("points to the panel in development", async () => {
    expect(await messages()).toEqual([
      {
        status: 401,
        body: "Select a user from the DevUI panel to view your dashboard.",
      },
      { status: 401, body: "Select a user from the DevUI panel." },
    ]);
  });

  it("asks people to log in in production", async () => {
    inProduction();
    expect(await messages()).toEqual([
      { status: 401, body: "Log in to view your dashboard." },
      { status: 401, body: "Log in to continue." },
    ]);
  });
});
