import type { components } from "../api/schema";

export type LoginRequest = components["schemas"]["LoginRequest"];
export type UserUpdate = components["schemas"]["UserUpdate"];
export type RegisterBody = {
  email: string;
  password: string;
  invite_token?: string;
  display_name?: string;
};

import { apiJson, jsonInit } from "./client";
import type { TokenPair, UserRead } from "./client";

export async function login(body: LoginRequest): Promise<TokenPair> {
  return apiJson<TokenPair>("/api/v1/auth/login", jsonInit("POST", body));
}

export async function register(body: RegisterBody): Promise<UserRead> {
  return apiJson<UserRead>("/api/v1/auth/register", jsonInit("POST", body));
}

/** Update own profile (display name in settings). */
export async function updateMe(body: UserUpdate): Promise<UserRead> {
  return apiJson<UserRead>("/api/v1/users/me", jsonInit("PATCH", body));
}

export async function logout(refreshToken: string): Promise<void> {
  await apiJson<void>("/api/v1/auth/logout", jsonInit("POST", { refresh_token: refreshToken }));
}

export async function fetchVersion(): Promise<string | null> {
  try {
    const data = await apiJson<{ version: string }>("/api/version");
    return data.version || null;
  } catch {
    return null; // spec: hide the badge rather than show a placeholder
  }
}
