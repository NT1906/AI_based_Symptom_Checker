/**
 * @file Tests for session restore and the logged-out state on expiry.
 * Owner: Nisarg · Task: S2-NIS-30 · Issue: #356 · Requirements: FR-02, NFR-03
 */

import { renderHook } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { fetchWithSession } from "../services/session";
import { useAuthStore } from "../stores/authStore";
import { server } from "../test/server";
import { useRestoreSession } from "./providers";

const USER = { id: "u-1", email: "patient@example.com", createdAt: "2026-11-30T08:00:00Z" };
const unauthorized = () => HttpResponse.json({ code: "UNAUTHORIZED" }, { status: 401 });

describe("useRestoreSession", () => {
  beforeEach(() => {
    useAuthStore.setState({ user: USER, status: "authenticated", errorMessage: null });
  });

  it("shows the user as logged out when the login can no longer be renewed", async () => {
    server.use(
      http.get("*/api/v1/history", unauthorized),
      http.post("*/api/v1/auth/refresh", unauthorized),
    );
    renderHook(() => useRestoreSession());

    await fetchWithSession("/api/v1/history");

    expect(useAuthStore.getState()).toMatchObject({ user: null, status: "unauthenticated" });
  });

  it("stops listening once unmounted", async () => {
    server.use(
      http.get("*/api/v1/history", unauthorized),
      http.post("*/api/v1/auth/refresh", unauthorized),
    );
    const { unmount } = renderHook(() => useRestoreSession());
    unmount();

    await fetchWithSession("/api/v1/history");

    expect(useAuthStore.getState().status).toBe("authenticated");
  });
});
