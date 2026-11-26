import { config } from "../config/env.js";
import { Message } from "../models/message.js";
import {
  clearSignBridgeRateLimit,
  noteSignBridgeRateLimit,
  signBridgeCooldownMs,
} from "./signbridgeGate.js";
import type { SignPoseSequence } from "../../../shared/types/signPose.js";

export class PoseServiceError extends Error {
  constructor(
    public status: number,
    message: string,
    public retryAfterMs?: number,
  ) {
    super(message);
    this.name = "PoseServiceError";
  }
}

/** Result of a pose lookup: either the sequence or a pending/retry signal. */
export type PoseLookup =
  | { status: "ready"; pose: SignPoseSequence }
  | {
      status: "pending";
      retryAfterMs: number;
      reason: "rate_limited" | "retrying";
    };

const CACHE_LIMIT = 128;
/** Call counters are only used for diagnostics; keep the map bounded. */
const CALL_COUNT_LIMIT = 500;

/** One inline upstream call per request. Rate-limited calls are retried in
 * the background so the browser gets a fast 202 instead of a 429 burst. */
const MAX_BACKGROUND_ATTEMPTS = 8;
const BASE_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 60_000;
/** Used when a 429 has no Retry-After header or retryAfterMs body field. */
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 2_000;
/** Time reported to clients while a background attempt is in flight. Long
 * enough to avoid hammering /pose during a Render cold start, short enough to
 * pick up a completed generation quickly. */
const RUNNING_RETRY_MS = 2_500;

const cache = new Map<string, SignPoseSequence>();
const inFlight = new Map<string, Promise<SignPoseSequence>>();
const callCounts = new Map<string, number>();

interface RetryState {
  messageId: string;
  text: string;
  attempts: number;
  nextAttemptAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  running: boolean;
  reason: "rate_limited" | "retrying";
}

/** Messages waiting on a background retry, keyed by `message:<id>`. A new
 * /pose request for the same message returns 202 without calling upstream. */
const retryStates = new Map<string, RetryState>();

/**
 * Serialise upstream calls. SignBridge rate-limits aggressively; allowing a
 * burst of chat messages to fan out in parallel is what keeps the limiter
 * active. Concurrency 1 is deliberate for the 2D pose endpoint.
 */
let upstreamChain: Promise<unknown> = Promise.resolve();

function withUpstreamSlot<T>(task: () => Promise<T>): Promise<T> {
  const run = upstreamChain.then(
    () => task(),
    () => task(),
  );
  upstreamChain = run.catch(() => undefined);
  return run;
}

function messageKey(messageId: string): string {
  return `message:${messageId}`;
}

function textKey(text: string): string {
  return `text:${text.trim().toLowerCase()}`;
}

function remember(key: string, pose: SignPoseSequence): void {
  if (cache.has(key)) cache.delete(key);
  if (cache.size >= CACHE_LIMIT) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey) cache.delete(oldestKey);
  }
  cache.set(key, pose);
}

function nextCallCount(messageId: string): number {
  if (callCounts.size >= CALL_COUNT_LIMIT && !callCounts.has(messageId)) {
    const oldest = callCounts.keys().next().value;
    if (oldest) callCounts.delete(oldest);
  }
  const count = (callCounts.get(messageId) ?? 0) + 1;
  callCounts.set(messageId, count);
  return count;
}

function validatePose(data: unknown): SignPoseSequence {
  const pose = data as Partial<SignPoseSequence> | null;
  if (
    !pose ||
    pose.status !== "ok" ||
    !Array.isArray(pose.joints) ||
    pose.joints.length === 0 ||
    !Array.isArray(pose.frames) ||
    pose.frames.length === 0 ||
    typeof pose.fps !== "number" ||
    pose.fps <= 0
  ) {
    throw new PoseServiceError(
      502,
      "The signing service returned an invalid pose sequence.",
    );
  }
  return pose as SignPoseSequence;
}

/** Parse either form allowed by RFC 9110: delay-seconds or an HTTP-date. */
function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value.trim());
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return undefined;
}

function clampWait(ms: number): number {
  return Math.min(Math.max(ms, 250), MAX_BACKOFF_MS);
}

/** Keep retry timers from holding a test/CLI process open. */
function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  (timer as unknown as { unref?: () => void }).unref?.();
}

function backoffMs(attempt: number, retryAfterMs?: number): number {
  // Take the longer of the server hint and our own exponential backoff: a
  // short Retry-After repeated every second keeps a windowed limiter tripped.
  const base = Math.max(
    retryAfterMs ?? 0,
    BASE_BACKOFF_MS * 2 ** Math.max(0, attempt - 1),
  );
  const jitter = Math.floor(Math.random() * Math.min(500, base * 0.2));
  return clampWait(base + jitter);
}

function pendingResult(state: RetryState): PoseLookup {
  const remaining = state.running
    ? RUNNING_RETRY_MS
    : Math.max(250, state.nextAttemptAt - Date.now());
  return {
    status: "pending",
    retryAfterMs: clampWait(remaining),
    reason: state.reason,
  };
}

async function persistPose(
  messageId: string,
  pose: SignPoseSequence,
): Promise<void> {
  try {
    // Mixed field, selected only by the pose route. Persisting here means a
    // restarted/slept Render instance serves the pose without calling
    // SignBridge again.
    await (Message as any).updateOne(
      { _id: messageId },
      { $set: { pose } },
    );
  } catch (err) {
    // Never fail a successful pose because the cache write failed.
    console.error(
      `[pose] could not persist pose for message ${messageId}:`,
      (err as Error).message,
    );
  }
}

async function requestPose(
  messageId: string,
  text: string,
): Promise<SignPoseSequence> {
  // Shared with the MP4 queue: while SignBridge is rate-limiting either
  // caller, fail fast instead of sending another request.
  const blockedFor = signBridgeCooldownMs();
  if (blockedFor !== undefined) {
    const seconds = Math.max(1, Math.ceil(blockedFor / 1000));
    throw new PoseServiceError(
      429,
      `The 2D signing service is rate-limiting requests. Please try again in about ${seconds}s.`,
      blockedFor,
    );
  }

  const callNumber = nextCallCount(messageId);
  // Per-message diagnostics: one line per real upstream call. If this number
  // grows for the same message, caching/single-flight is not working.
  console.info(
    `[pose] SignBridge call #${callNumber} for message ${messageId}`,
  );

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.signbridgeTimeoutMs);
  const startedAt = Date.now();

  try {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (config.signbridgeApiKey) headers["x-api-key"] = config.signbridgeApiKey;

    const baseUrl = config.signbridgeUrl.trim().replace(/\/+$/, "");
    const res = await fetch(`${baseUrl}/v1/animations/structured`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const headerRetryMs = parseRetryAfter(res.headers.get("retry-after"));
      const body = (await res.json().catch(() => null)) as {
        error?: string;
        detail?: string;
        retryAfterMs?: number;
        retry_after?: number;
      } | null;
      const bodyRetryMs =
        typeof body?.retryAfterMs === "number"
          ? body.retryAfterMs
          : typeof body?.retry_after === "number"
            ? body.retry_after * 1000
            : undefined;
      const retryAfterMs = headerRetryMs ?? bodyRetryMs;
      const detail = body?.detail ?? body?.error ?? `SignBridge returned ${res.status}`;

      if (res.status !== 422) {
        const rateLimitHeaders = [
          "retry-after",
          "ratelimit-limit",
          "ratelimit-remaining",
          "ratelimit-reset",
          "x-ratelimit-limit",
          "x-ratelimit-remaining",
          "x-ratelimit-reset",
        ]
          .map((name) => {
            const value = res.headers.get(name);
            return value ? `${name}=${value}` : null;
          })
          .filter(Boolean)
          .join(" ");
        console.warn(
          `[pose] SignBridge ${res.status} for message ${messageId} url=${baseUrl} detail=${detail}${rateLimitHeaders ? ` ${rateLimitHeaders}` : ""}`,
        );
      }

      if (res.status === 429) {
        // Escalates on consecutive 429s; never trusts a short hint verbatim.
        const effectiveRetryMs = noteSignBridgeRateLimit(
          retryAfterMs ?? DEFAULT_RATE_LIMIT_COOLDOWN_MS,
        );
        const seconds = Math.max(1, Math.ceil(effectiveRetryMs / 1000));
        throw new PoseServiceError(
          429,
          `The 2D signing service is rate-limiting requests. Please try again in about ${seconds}s.`,
          effectiveRetryMs,
        );
      }
      if (res.status === 422) {
        throw new PoseServiceError(
          422,
          `No 2D sign is available for some of this message. ${detail}`,
        );
      }
      if (res.status === 503) {
        throw new PoseServiceError(
          503,
          "The 2D signing service is temporarily unavailable.",
          retryAfterMs,
        );
      }
      throw new PoseServiceError(502, `The 2D signing service failed: ${detail}`);
    }

    clearSignBridgeRateLimit();
    return validatePose(await res.json());
  } catch (err) {
    if (err instanceof PoseServiceError) throw err;
    if ((err as Error).name === "AbortError") {
      throw new PoseServiceError(504, "The 2D signing service timed out.");
    }
    throw new PoseServiceError(
      502,
      "Could not reach the 2D signing service.",
    );
  } finally {
    clearTimeout(timer);
    // Render logs: separates network/engine latency from our retry backoff.
    console.info(
      `[pose] SignBridge call #${callNumber} for message ${messageId} took ${Date.now() - startedAt}ms`,
    );
  }
}

/** One gated upstream attempt plus cache persistence. */
async function generatePose(
  messageId: string,
  text: string,
): Promise<SignPoseSequence> {
  if (!config.signbridgeEnabled) {
    throw new PoseServiceError(
      503,
      "2D signing is not enabled on this server.",
    );
  }

  const pose = await withUpstreamSlot(() => requestPose(messageId, text));
  remember(messageKey(messageId), pose);
  remember(textKey(text), pose);
  await persistPose(messageId, pose);
  return pose;
}

function scheduleUpstreamRetry(
  messageId: string,
  text: string,
  attempt: number,
  waitMs: number,
  reason: "rate_limited" | "retrying",
): void {
  const idKey = messageKey(messageId);
  if (retryStates.has(idKey)) return;

  const boundedWait = clampWait(waitMs);
  const state: RetryState = {
    messageId,
    text,
    attempts: attempt,
    nextAttemptAt: Date.now() + boundedWait,
    timer: null,
    running: false,
    reason,
  };
  const timer = setTimeout(() => {
    void runScheduledRetry(state);
  }, boundedWait);
  state.timer = timer;
  unrefTimer(timer);
  retryStates.set(idKey, state);

  console.warn(
    `[pose] message ${messageId} rate-limited; background retry ${attempt} in ${boundedWait}ms`,
  );
}

async function runScheduledRetry(state: RetryState): Promise<void> {
  const idKey = messageKey(state.messageId);
  if (retryStates.get(idKey) !== state) return;

  state.running = true;
  state.timer = null;
  state.nextAttemptAt = Date.now() + RUNNING_RETRY_MS;

  try {
    await generatePose(state.messageId, state.text);
    retryStates.delete(idKey);
    console.info(
      `[pose] background retry succeeded for message ${state.messageId} (attempt ${state.attempts})`,
    );
  } catch (err) {
    if (retryStates.get(idKey) !== state) return;

    const serviceError = err instanceof PoseServiceError ? err : null;
    const retryable =
      serviceError !== null &&
      (serviceError.status === 429 || serviceError.status === 503);

    if (retryable && state.attempts < MAX_BACKGROUND_ATTEMPTS) {
      state.attempts += 1;
      const waitMs = backoffMs(state.attempts, serviceError.retryAfterMs);
      state.running = false;
      state.reason =
        serviceError.status === 429 ? "rate_limited" : "retrying";
      state.nextAttemptAt = Date.now() + waitMs;
      const timer = setTimeout(() => {
        void runScheduledRetry(state);
      }, waitMs);
      state.timer = timer;
      unrefTimer(timer);
      console.warn(
        `[pose] message ${state.messageId} retry ${state.attempts} in ${waitMs}ms (${serviceError.message})`,
      );
      return;
    }

    retryStates.delete(idKey);
    console.error(
      `[pose] background retry gave up for message ${state.messageId} after ${state.attempts} attempt(s):`,
      serviceError?.message ?? (err as Error).message,
    );
  }
}

/**
 * Return the pose for a message, or a pending signal while SignBridge is
 * rate-limiting. `persistedPose` is the value already loaded from the message
 * document, avoiding a second database read in the route handler.
 */
export async function getMessagePose(
  messageId: string,
  text: string,
  persistedPose?: SignPoseSequence | null,
): Promise<PoseLookup> {
  const idKey = messageKey(messageId);
  const txtKey = textKey(text);

  if (persistedPose) {
    try {
      const pose = validatePose(persistedPose);
      remember(idKey, pose);
      remember(txtKey, pose);
      return { status: "ready", pose };
    } catch {
      // Corrupt/legacy cache entry: fall through and regenerate.
    }
  }

  const cached = cache.get(idKey) ?? cache.get(txtKey);
  if (cached) {
    remember(idKey, cached);
    remember(txtKey, cached);
    // A text-cache hit can come from a different message; persist it for this
    // message too so a restarted instance never calls SignBridge again.
    if (!persistedPose) void persistPose(messageId, cached);
    return { status: "ready", pose: cached };
  }

  // A background retry is already scheduled or running for this message.
  // Do not call SignBridge again; tell the client when to poll.
  const retryState = retryStates.get(idKey);
  if (retryState) return pendingResult(retryState);

  // Single-flight: concurrent requests for the same message (or identical
  // text) share one SignBridge call instead of generating in parallel.
  const pending = inFlight.get(idKey) ?? inFlight.get(txtKey);
  if (pending) {
    try {
      const pose = await pending;
      if (!persistedPose) void persistPose(messageId, pose);
      return { status: "ready", pose };
    } catch (err) {
      if (err instanceof PoseServiceError && err.status === 429) {
        const waitMs = backoffMs(2, err.retryAfterMs);
        scheduleUpstreamRetry(messageId, text, 2, waitMs, "rate_limited");
        return { status: "pending", retryAfterMs: waitMs, reason: "rate_limited" };
      }
      throw err;
    }
  }

  let job: Promise<SignPoseSequence>;
  job = generatePose(messageId, text).finally(() => {
    if (inFlight.get(idKey) === job) inFlight.delete(idKey);
    if (inFlight.get(txtKey) === job) inFlight.delete(txtKey);
  });

  inFlight.set(idKey, job);
  inFlight.set(txtKey, job);

  try {
    return { status: "ready", pose: await job };
  } catch (err) {
    if (err instanceof PoseServiceError && err.status === 429) {
      const waitMs = backoffMs(2, err.retryAfterMs);
      scheduleUpstreamRetry(messageId, text, 2, waitMs, "rate_limited");
      return { status: "pending", retryAfterMs: waitMs, reason: "rate_limited" };
    }
    throw err;
  }
}

export function clearPoseCache(): void {
  for (const state of retryStates.values()) {
    if (state.timer) clearTimeout(state.timer);
  }
  retryStates.clear();
  cache.clear();
  inFlight.clear();
  callCounts.clear();
  clearSignBridgeRateLimit();
}
