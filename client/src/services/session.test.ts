/**
 * @file Tests for login session renewal.
 * Owner: Nisarg · Task: S2-NIS-30 · Issue: #356 · Requirements: FR-02, NFR-03
 */

import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import { server } from "../test/server";
import { fetchWithSession, onSessionExpired, refreshSession } from "./session";

const USER = { id: "u-1", email: "patient@example.com", createdAt: "2026-11-30T08:00:00Z" };

/** Serve `/api/v1/history` with 401 until the session has been renewed. */
function historyNeedsRenewal(refreshStatus: number) {
  const calls = { history: 0, refresh: 0 };
  let renewed = false;
  server.use(
    http.get("*/api/v1/history", () => {
      calls.history += 1;
      return renewed
        ? HttpResponse.json({ items: [], nextOffset: null })
        : HttpResponse.json({ code: "UNAUTHORIZED" }, { status: 401 });
    }),
    http.post("*/api/v1/auth/refresh", () => {
      calls.refresh += 1;
      if (refreshStatus !== 200) {
        return HttpResponse.json({ code: "UNAUTHORIZED" }, { status: refreshStatus });
      }
      renewed = true;
      return HttpResponse.json(USER);
    }),
  );
  return calls;
}

describe("session renewal", () => {
  const stopListening: Array<() => void> = [];
  afterEach(() => {
    while (stopListening.length) stopListening.pop()?.();
  });

  it("passes a successful response through without renewing", async () => {
    const calls = historyNeedsRenewal(200);
    server.use(http.get("*/api/v1/profile", () => HttpResponse.json({ ok: true })));

    const response = await fetchWithSession("/api/v1/profile");

    expect(response.status).toBe(200);
    expect(calls.refresh).toBe(0);
  });

  it("renews an expired login once and repeats the request", async () => {
    const calls = historyNeedsRenewal(200);

    const response = await fetchWithSession("/api/v1/history");

    expect(response.status).toBe(200);
    expect(calls).toEqual({ history: 2, refresh: 1 });
  });

  it("builds the request again for the retry, so a new CSRF token is sent", async () => {
    historyNeedsRenewal(200);
    const build = vi.fn(() => ({ headers: { "X-CSRF-Token": "t" } }));

    await fetchWithSession("/api/v1/history", build);

    expect(build).toHaveBeenCalledTimes(2);
  });

  it("returns the 401 and tells listeners when the login cannot be renewed", async () => {
    const calls = historyNeedsRenewal(401);
    const expired = vi.fn();
    stopListening.push(onSessionExpired(expired));

    const response = await fetchWithSession("/api/v1/history");

    expect(response.status).toBe(401);
    expect(calls).toEqual({ history: 1, refresh: 1 });
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it("stops calling a listener after it is removed", async () => {
    historyNeedsRenewal(401);
    const expired = vi.fn();
    onSessionExpired(expired)();

    await fetchWithSession("/api/v1/history");

    expect(expired).not.toHaveBeenCalled();
  });

  it("shares one renewal between requests that fail at the same time", async () => {
    const calls = historyNeedsRenewal(200);

    const responses = await Promise.all([
      fetchWithSession("/api/v1/history"),
      fetchWithSession("/api/v1/history"),
      fetchWithSession("/api/v1/history"),
    ]);

    expect(responses.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(calls.refresh).toBe(1);
  });

  it("returns the user on renewal and null when the network fails", async () => {
    historyNeedsRenewal(200);
    await expect(refreshSession()).resolves.toEqual(USER);

    server.use(http.post("*/api/v1/auth/refresh", () => HttpResponse.error()));
    await expect(refreshSession()).resolves.toBeNull();
  });
});
