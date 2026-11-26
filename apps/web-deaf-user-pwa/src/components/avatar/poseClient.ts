import { ApiError, api } from "../../services/api";
import type { SignPoseSequence } from "../../../../../shared/types/signPose";

const CACHE_LIMIT = 24;
/** 429/503 retries. Sequential and bounded: a burst only keeps the upstream
 * limiter active. */
const MAX_ERROR_ATTEMPTS = 10;
/** 202 means the server is already retrying in the background (for example
 * during a Render cold start). Keep polling longer instead of abandoning a
 * generation that is still in progress. */
const MAX_PENDING_POLLS = 60;
const MAX_TOTAL_WAIT_MS = 120_000;
const BASE_RETRY_MS = 1_500;
const MAX_WAIT_MS = 60_000;
const MIN_WAIT_MS = 500;

const cache = new Map<string, SignPoseSequence>();

export interface PoseRetryInfo {
  attempt: number;
  waitMs: number;
  status: number;
  maxAttempts: number;
}

export interface LoadSignPoseOptions {
  /** Called when a rate limit or temporary outage is retried, so the UI can
   * show a pending/retry state instead of declaring the sign unavailable. */
  onRetry?: (info: PoseRetryInfo) => void;
  /** Aborts only this caller's wait. The shared job keeps running so another
   * mounted player (or StrictMode's second effect run) can reuse it. */
  signal?: AbortSignal;
}

type RetryListener = (info: PoseRetryInfo) => void;

interface PoseJob {
  promise: Promise<SignPoseSequence>;
  listeners: Set<RetryListener>;
}

const inFlight = new Map<string, PoseJob>();

function key(sessionId: string, messageId: string): string {
  return `${sessionId}:${messageId}`;
}

function remember(cacheKey: string, pose: SignPoseSequence): void {
  if (cache.has(cacheKey)) cache.delete(cacheKey);
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(cacheKey, pose);
}

function isTemporaryFailure(err: unknown): err is ApiError {
  return (
    err instanceof ApiError &&
    (err.status === 0 ||
      err.status === 429 ||
      err.status === 503 ||
      err.status === 504)
  );
}

function clampWait(ms: number): number {
  return Math.min(Math.max(ms, MIN_WAIT_MS), MAX_WAIT_MS);
}

function backoffMs(attempt: number): number {
  return clampWait(BASE_RETRY_MS * 2 ** Math.max(0, attempt - 1));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function abortError(): Error {
  const err = new Error("The pose request was cancelled.");
  err.name = "AbortError";
  return err;
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

/** Reject this caller when its effect unmounts without cancelling the shared
 * request that other players may still be waiting on. */
function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError());

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(abortError());
    };
    const cleanup = () => signal.removeEventListener("abort", onAbort);

    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (err) => {
        cleanup();
        reject(err);
      },
    );
  });
}

async function fetchPose(
  sessionId: string,
  messageId: string,
  notify: RetryListener,
): Promise<SignPoseSequence> {
  let lastWaitMs = BASE_RETRY_MS;
  let lastStatus = 202;
  let attempts = 0;
  let errorAttempts = 0;
  let pendingPolls = 0;
  const deadline = Date.now() + MAX_TOTAL_WAIT_MS;

  while (Date.now() < deadline) {
    attempts += 1;
    try {
      const result = await api.getMessagePose(sessionId, messageId);
      if ("pose" in result) return result.pose;

      // HTTP 202: the backend is waiting out SignBridge's rate limit (or a
      // cold start) in the background. Poll at the interval it asks for; do
      // not parallelise.
      lastStatus = 202;
      lastWaitMs = clampWait(result.retryAfterMs);
      pendingPolls += 1;
      if (pendingPolls >= MAX_PENDING_POLLS) break;
    } catch (err) {
      if (!isTemporaryFailure(err)) throw err;
      lastStatus = err.status;
      lastWaitMs = clampWait(err.retryAfterMs ?? backoffMs(attempts));
      errorAttempts += 1;
      if (errorAttempts >= MAX_ERROR_ATTEMPTS) break;
    }

    if (Date.now() + lastWaitMs >= deadline) break;

    notify({
      attempt: attempts,
      waitMs: lastWaitMs,
      status: lastStatus,
      maxAttempts:
        lastStatus === 202 ? MAX_PENDING_POLLS : MAX_ERROR_ATTEMPTS,
    });

    const jitter = Math.floor(Math.random() * 250);
    await delay(lastWaitMs + jitter);
  }

  throw new Error(
    "The signing service is taking longer than expected. Please try again in a moment.",
  );
}

function startJob(sessionId: string, messageId: string): PoseJob {
  const cacheKey = key(sessionId, messageId);
  const listeners = new Set<RetryListener>();

  const notify: RetryListener = (info) => {
    for (const listener of listeners) listener(info);
  };

  let job: PoseJob | undefined;
  const raw = fetchPose(sessionId, messageId, notify)
    .then((pose) => {
      remember(cacheKey, pose);
      return pose;
    })
    .finally(() => {
      if (job && inFlight.get(cacheKey) === job) inFlight.delete(cacheKey);
    });

  // A job may outlive every caller (for example all players unmounted while a
  // retry is sleeping). Mark rejections handled so that does not surface as an
  // unhandled promise rejection.
  void raw.catch(() => undefined);

  job = { promise: raw, listeners };
  inFlight.set(cacheKey, job);
  return job;
}

export async function loadSignPose(
  sessionId: string,
  messageId: string,
  options: LoadSignPoseOptions = {},
): Promise<SignPoseSequence> {
  const cacheKey = key(sessionId, messageId);
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  // Two components can render the same message at once (for example the
  // conversation list and the incoming-message pop-up). Share one loop.
  const job = inFlight.get(cacheKey) ?? startJob(sessionId, messageId);
  const listener = options.onRetry;
  if (listener) job.listeners.add(listener);

  try {
    return await raceWithAbort(job.promise, options.signal);
  } finally {
    if (listener) job.listeners.delete(listener);
  }
}

export function clearSignPoseCache(): void {
  cache.clear();
  inFlight.clear();
}
