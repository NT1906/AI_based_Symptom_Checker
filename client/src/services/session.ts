/**
 * @file Keeps the login session alive by renewing the access cookie.
 * Owner: Nisarg · Task: S2-NIS-30 · Issue: #356 · Requirements: FR-02, NFR-03
 *
 * The access cookie lasts 15 minutes; the refresh cookie lasts days and is only
 * sent to `/api/v1/auth`. When a request comes back 401, `fetchWithSession`
 * asks the server for a new access cookie once and repeats the request.
 * Tokens stay in HttpOnly cookies and are never read or stored here.
 */

import type { UserRead } from "../types";

/** Server route that rotates the refresh cookie and issues a new access cookie. */
export const REFRESH_PATH = "/api/v1/auth/refresh";

/** Request options, or a function that builds them, so a retry can re-read the CSRF cookie. */
export type SessionRequestInit = RequestInit | (() => RequestInit);

type ExpiredListener = () => void;

let pendingRefresh: Promise<UserRead | null> | null = null;
const expiredListeners = new Set<ExpiredListener>();

/**
 * Ask the server for a fresh access cookie.
 *
 * Calls made while one renewal is running share it: the server rotates the
 * refresh cookie, so a second call with the old cookie would be refused.
 *
 * @returns The logged-in user, or null when the session cannot be renewed.
 */
export function refreshSession(): Promise<UserRead | null> {
  pendingRefresh ??= (async () => {
    try {
      const response = await fetch(new URL(REFRESH_PATH, window.location.origin), {
        method: "POST",
        credentials: "include",
      });
      if (!response.ok) return null;
      return (await response.json()) as UserRead;
    } catch {
      return null;
    } finally {
      pendingRefresh = null;
    }
  })();
  return pendingRefresh;
}

/**
 * Run `listener` whenever the session has ended and could not be renewed.
 *
 * @param listener - Called with no arguments.
 * @returns A function that removes the listener.
 */
export function onSessionExpired(listener: ExpiredListener): () => void {
  expiredListeners.add(listener);
  return () => {
    expiredListeners.delete(listener);
  };
}

/** Tell every listener the session is over. */
function notifyExpired(): void {
  for (const listener of expiredListeners) listener();
}

/**
 * `fetch` for routes that need the login: on 401 it renews the session once
 * and retries. If renewal fails, listeners are told and the 401 is returned.
 *
 * @param path - Relative API path.
 * @param init - Request options, or a function that builds them per attempt.
 * @returns The response of the last attempt.
 */
export async function fetchWithSession(
  path: string,
  init: SessionRequestInit = {},
): Promise<Response> {
  const build = typeof init === "function" ? init : () => init;
  const url = new URL(path, window.location.origin);
  const response = await fetch(url, { credentials: "include", ...build() });
  if (response.status !== 401) return response;

  const user = await refreshSession();
  if (!user) {
    notifyExpired();
    return response;
  }
  return fetch(url, { credentials: "include", ...build() });
}
