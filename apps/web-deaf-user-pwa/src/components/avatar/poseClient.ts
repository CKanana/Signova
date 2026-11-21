import { ApiError, api } from "../../services/api";
import type { SignPoseSequence } from "../../../../../shared/types/signPose";

const CACHE_LIMIT = 24;
/** Two attempts total. More retries make an upstream rate limit worse. */
const MAX_ATTEMPTS = 2;
const BASE_RETRY_MS = 1500;
const MAX_WAIT_MS = 60_000;

const cache = new Map<string, SignPoseSequence>();
const inFlight = new Map<string, Promise<SignPoseSequence>>();

export interface PoseRetryInfo {
  attempt: number;
  waitMs: number;
  status: number;
}

export interface LoadSignPoseOptions {
  /** Called when a rate limit or temporary outage is retried, so the UI can
   * show a pending/retry state instead of declaring the sign unavailable. */
  onRetry?: (info: PoseRetryInfo) => void;
}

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
    (err.status === 429 || err.status === 503)
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchPose(
  sessionId: string,
  messageId: string,
  options: LoadSignPoseOptions,
): Promise<SignPoseSequence> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const { pose } = await api.getMessagePose(sessionId, messageId);
      return pose;
    } catch (err) {
      if (!isTemporaryFailure(err) || attempt >= MAX_ATTEMPTS) throw err;

      // A long Retry-After means the service does not want another call soon:
      // surface the retry state now instead of retrying too early.
      const requestedWaitMs = err.retryAfterMs;
      if (requestedWaitMs !== undefined && requestedWaitMs > MAX_WAIT_MS) throw err;

      const waitMs = Math.min(
        requestedWaitMs ?? BASE_RETRY_MS * 2 ** (attempt - 1),
        MAX_WAIT_MS,
      );
      options.onRetry?.({ attempt, waitMs, status: err.status });
      await delay(waitMs + Math.floor(Math.random() * 250));
    }
  }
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
  // conversation list and the incoming-message pop-up). Share one request.
  const pending = inFlight.get(cacheKey);
  if (pending) return pending;

  let job: Promise<SignPoseSequence>;
  job = fetchPose(sessionId, messageId, options)
    .then((pose) => {
      remember(cacheKey, pose);
      return pose;
    })
    .finally(() => {
      if (inFlight.get(cacheKey) === job) inFlight.delete(cacheKey);
    });

  inFlight.set(cacheKey, job);
  return job;
}

export function clearSignPoseCache(): void {
  cache.clear();
  inFlight.clear();
}
