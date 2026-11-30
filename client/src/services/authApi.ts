
/**
 * @file Typed authentication API services.
 * Owner: Rutva · Task: S2-RUT-1 · Issue: #180
 * Change password: Nisarg · Task: S2-NIS-18 · Issue: #315
 * Session renewal on 401: Nisarg · Task: S2-NIS-30 · Issue: #356
 *
 * Uses HttpOnly session cookies and generated OpenAPI contracts.
 * Credentials and authentication tokens are never persisted in browser storage.
 */

import type {
  ErrorResponse,
  LogoutResponse,
  UserLoginRequest,
  UserRead,
  UserRegisterRequest,
} from "../types";
import { csrfHeaders } from "./csrf";
import { fetchWithSession, type SessionRequestInit } from "./session";

/** Structured error returned by an authentication API request. */
export class AuthApiError extends Error {
  /** HTTP status returned by the server. */
  readonly status: number;

  /** Machine-readable error code, when supplied by the API. */
  readonly code?: string;

  /** Request identifier supplied by the API, when available. */
  readonly requestId?: string;

  /**
   * Create a typed authentication API error.
   *
   * @param status - HTTP response status.
   * @param payload - Parsed API error payload, if available.
   */
  constructor(status: number, payload?: ErrorResponse) {
    super(payload?.message ?? "The authentication service could not complete the request.");
    this.name = "AuthApiError";
    this.status = status;
    this.code = payload?.code;
    this.requestId = payload?.requestId;
  }
}

/**
 * Check whether an unknown value matches the generated API error contract.
 *
 * @param value - Value received from the server.
 * @returns Whether the value is an API error response.
 */
function isErrorResponse(value: unknown): value is ErrorResponse {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const payload = value as Record<string, unknown>;

  return (
    typeof payload.code === "string" &&
    typeof payload.message === "string" &&
    typeof payload.requestId === "string"
  );
}

/**
 * Send an authentication request and return its typed JSON response.
 *
 * @param path - Relative API path.
 * @param init - Fetch configuration, or a function that builds it per attempt.
 * @param renew - Whether a 401 should renew the login and retry once. Only for
 * routes that need an existing login; never for login, register or logout,
 * where 401 means wrong credentials or no session (S2-NIS-30, #356).
 * @returns Parsed response matching the generated OpenAPI type.
 * @throws AuthApiError when the server returns an unsuccessful status.
 */
async function requestJson<T>(
  path: string,
  init: SessionRequestInit = {},
  renew = false,
): Promise<T> {
  const build = (): RequestInit => {
    const options = typeof init === "function" ? init() : init;
    return {
      ...options,
      credentials: "include",
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...options.headers,
      },
    };
  };
  const response = renew
    ? await fetchWithSession(path, build)
    : await fetch(new URL(path, window.location.origin), build());

  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);

    throw new AuthApiError(
      response.status,
      isErrorResponse(payload) ? payload : undefined,
    );
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

/**
 * Register a new user account.
 *
 * @param request - Registration credentials.
 * @returns Newly created user account.
 */
export function registerUser(
  request: UserRegisterRequest,
): Promise<UserRead> {
  return requestJson<UserRead>("/api/v1/auth/register", {
    method: "POST",
    body: JSON.stringify(request),
  });
}

/**
 * Authenticate an existing user and establish a session cookie.
 *
 * @param request - Login credentials.
 * @returns Authenticated user account.
 */
export function loginUser(
  request: UserLoginRequest,
): Promise<UserRead> {
  return requestJson<UserRead>("/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify(request),
  });
}

/**
 * Terminate the current authenticated session.
 *
 * @returns Logout confirmation.
 */
export function logoutUser(): Promise<LogoutResponse> {
  return requestJson<LogoutResponse>("/api/v1/auth/logout", {
    method: "POST",
  });
}

/**
 * Retrieve the currently authenticated user using the session cookie.
 * An expired access cookie is renewed with the refresh cookie first.
 *
 * @returns Current user account.
 */
export function getCurrentUser(): Promise<UserRead> {
  return requestJson<UserRead>("/api/v1/auth/me", {}, true);
}

/** Payload for changing the logged-in user's password. */
export type ChangePasswordRequest = {
  /** The password the user logs in with now. */
  currentPassword: string;
  /** The new password (8 to 128 characters). */
  newPassword: string;
};

/**
 * Change the logged-in user's password (S2-NIS-18, #315).
 *
 * @param request - Current and new password.
 * @returns Resolves when the password was changed; the session stays active.
 * @throws AuthApiError: 422 for a wrong current or invalid new password, 401 when logged out.
 */
export function changePassword(request: ChangePasswordRequest): Promise<void> {
  // Built per attempt so a retry after renewal sends the new CSRF token.
  return requestJson<void>(
    "/api/v1/auth/change-password",
    () => ({
      method: "POST",
      body: JSON.stringify(request),
      headers: csrfHeaders(),
    }),
    true,
  );
}
