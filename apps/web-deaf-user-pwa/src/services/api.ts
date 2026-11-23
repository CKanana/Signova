import { API_BASE_URL } from "../config";
import type {
  Organisation,
  Teller,
  KioskSessionResponse,
  MessageRecord,
  TranslateResponse,
  SessionRecord,
} from "../../../../shared/types/mobile";
import type { SignPoseLookupResponse } from "../../../../shared/types/signPose";

/**
 * Typed REST client for the Signova backend.
 *
 * Device/session calls pass a Bearer token (the DEAF_USER token issued at
 * session creation). Public kiosk calls need no token.
 */

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
    public retryAfterMs?: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Read Retry-After from a 429 response (delay-seconds or HTTP-date). */
function parseRetryAfter(res: Response): number | undefined {
  const raw = res.headers.get("retry-after");
  if (!raw) return undefined;
  const seconds = Number(raw.trim());
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));
  const date = Date.parse(raw);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return undefined;
}

function readStoredToken(): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage.getItem("signova.accessToken");
  } catch {
    return null;
  }
}

/**
 * Seed the in-memory token from storage at module load. Avatar/pose requests
 * can start before the SessionProvider's bootstrap effect runs; without this
 * they would go out without an Authorization header and get a 401.
 */
let authToken: string | null = readStoredToken();

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  if (!authToken) authToken = readStoredToken();
  return authToken;
}

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH";
  body?: unknown;
  auth?: boolean;
}

async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const useAuth = opts.auth ?? true;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (useAuth) {
    const token = getAuthToken();
    if (token) headers.authorization = `Bearer ${token}`;
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, {
      method: opts.method ?? "GET",
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch (networkErr) {
    throw new ApiError(0, "NETWORK_ERROR", "Could not reach the Signova service.", networkErr);
  }

  const data = await res.json().catch(() => null);

  if (!res.ok) {
    const body = data as {
      error?: { code?: string; message?: string; details?: unknown } | string;
      retryAfterMs?: number;
    } | null;
    const err = typeof body?.error === "object" && body.error ? body.error : null;
    const message =
      err?.message ??
      (typeof body?.error === "string"
        ? body.error
        : `Request failed (${res.status})`);
    throw new ApiError(
      res.status,
      err?.code ?? "UNKNOWN",
      message,
      err?.details,
      typeof body?.retryAfterMs === "number"
        ? body.retryAfterMs
        : parseRetryAfter(res),
    );
  }

  return data as T;
}

/* ---------- Public kiosk endpoints (no auth) ---------- */

export const api = {
  getOrganisation: () =>
    request<{ organization: Organisation }>("/api/kiosk/organization", { auth: false }),

  getTellers: () =>
    request<{ organizationId: string; tellers: Teller[] }>("/api/kiosk/tellers", { auth: false }),

  createSession: (input: { tellerId: string; method: "sign" | "text"; deviceId: string }) =>
    request<KioskSessionResponse>("/api/kiosk/sessions", {
      method: "POST",
      body: input,
      auth: false,
    }),

  /* ---------- Session-scoped endpoints (auth required) ---------- */

  getMessages: (sessionId: string) =>
    request<{ messages: MessageRecord[] }>(`/api/sessions/${sessionId}/messages`),

  getMessagePose: (sessionId: string, messageId: string) =>
    request<SignPoseLookupResponse>(
      `/api/sessions/${sessionId}/messages/${messageId}/pose`,
    ),

  sendMessage: (
    sessionId: string,
    body: {
      sender: "USER" | "STAFF";
      text: string;
      method: "sign" | "text" | "speech";
      confidence?: number;
      isConfirmed?: boolean;
      /** Optional message metadata; extra fields do not break the Teller contract. */
      inputMethod?: "sign" | "text";
    },
  ) =>
    request<{ message: MessageRecord }>(`/api/sessions/${sessionId}/messages`, {
      method: "POST",
      body,
    }),

  translate: (sessionId: string, body: { input?: unknown; durationMs?: number }) =>
    request<TranslateResponse>(`/api/sessions/${sessionId}/translate`, { method: "POST", body }),

  endSession: (sessionId: string) =>
    request<{ session: SessionRecord }>(`/api/sessions/${sessionId}/status`, {
      method: "PATCH",
      body: { status: "ENDED", endReason: "USER_ENDED" },
    }),

  /** Recovery: fetch the Deaf user's latest CONNECTING/ACTIVE session. */
  getCurrentSession: () =>
    request<{ session: SessionRecord | null }>("/api/sessions/current"),

  /** Phase 2: request the animation again for one message. */
  retryAnimation: (sessionId: string, messageId: string) =>
    request<{ message: MessageRecord }>(`/api/sessions/${sessionId}/messages/${messageId}/retry`, {
      method: "POST",
    }),
};
