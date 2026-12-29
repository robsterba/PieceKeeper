import { request } from "@playwright/test";

import { ADMIN_EMAIL, ADMIN_PASSWORD } from "./tests/helpers";

// The first account on a fresh database becomes the superuser (the instance
// owner), and many specs log in e2e-admin expecting that role. Which spec
// file sorts first must never decide who owns the instance — bootstrap the
// admin before any spec can register a user.
export default async function globalSetup(): Promise<void> {
  const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:8000";
  const ctx = await request.newContext({ baseURL });
  try {
    await ctx.post("/api/v1/auth/register", {
      data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    const login = await ctx.post("/api/v1/auth/login", {
      data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    if (!login.ok()) {
      throw new Error(`global setup: admin login failed (${login.status()})`);
    }
  } finally {
    await ctx.dispose();
  }
}
