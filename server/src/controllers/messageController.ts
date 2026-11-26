import type { Request, Response } from "express";
import { z } from "zod";
import { validate } from "../middleware/validate.js";
import {
  listMessages,
  sendMessage,
  enqueueAnimationJob,
  isVideoRenderingEnabled,
  pruneOldVideos,
  resolveVideoPath,
} from "../services/messageService.js";
import { paramId } from "../utils/params.js";
import { getIO } from "../realtime/gateway.js";
import { sessionRoom, S2C_STAFF, S2C_MOBILE, NAMESPACE, orgTellersRoom } from "../realtime/events.js";
import { Message } from "../models/message.js";
import { getSessionById } from "../services/sessionService.js";
import {
  getMessagePose,
  PoseServiceError,
} from "../services/poseService.js";
import fs from "node:fs";
import type { IMessage } from "../models/message.js";
import type { IAnimation } from "../models/message.js";

const sendSchema = z.object({
  sender: z.enum(["USER", "STAFF"]),
  text: z.string().min(1).max(2000),
  method: z.enum(["sign", "text", "speech"]),
  confidence: z.number().min(0).max(1).optional(),
  isConfirmed: z.boolean().optional(),
});

function serializeAnimation(m: IMessage) {
  const a = m.animation;
  if (!a) return null;
  return {
    status: a.status,
    url: a.url ?? null,
    durationMs: a.durationMs ?? null,
    requestedAt: a.requestedAt ? a.requestedAt.toISOString() : null,
    readyAt: a.readyAt ? a.readyAt.toISOString() : null,
    error: a.error ?? null,
  };
}

function serializeMessage(m: IMessage) {
  return {
    id: m._id.toString(),
    sessionId: m.session.toString(),
    sender: m.sender,
    text: m.text,
    method: m.method,
    confidence: m.confidence,
    isConfirmed: m.sender === "STAFF" ? true : m.isConfirmed,
    timestamp: m.timestamp.toISOString(),
    animation: serializeAnimation(m),
  };
}

export const listMessagesHandler = async (req: Request, res: Response): Promise<void> => {
  const messages = (await listMessages(req.auth!.orgId, paramId(req))) as unknown as IMessage[];
  res.json({ messages: messages.map((m) => ({ ...m.toJSON(), animation: serializeAnimation(m) })) });
};

export const getMessagePoseHandler = async (
  req: Request,
  res: Response,
): Promise<void> => {
  const orgId = req.auth!.orgId;
  const sessionId = paramId(req);
  const messageId = paramId(req, "messageId");

  const session = await getSessionById(orgId, sessionId).catch(() => null);
  if (!session) {
    res.status(404).json({ error: "Session not found" });
    return;
  }

  if (
    req.auth!.role === "DEAF_USER" &&
    session.deafUser.toString() !== String(req.auth!.sub)
  ) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const message = (await (Message as any)
    .findOne({
      _id: messageId,
      session: sessionId,
    })
    .select("+pose")) as IMessage | null;

  if (!message) {
    res.status(404).json({ error: "Message not found" });
    return;
  }
  if (message.sender !== "STAFF") {
    res.status(400).json({ error: "Pose is only available for staff messages" });
    return;
  }

  try {
    const result = await getMessagePose(
      messageId,
      message.text,
      message.pose ?? null,
    );
    if (result.status === "pending") {
      // SignBridge is rate-limiting. Keep waiting server-side and ask the
      // browser to poll, rather than forwarding a 429 burst.
      res.setHeader(
        "Retry-After",
        String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))),
      );
      res.status(202).json({
        status: "pending",
        retryAfterMs: result.retryAfterMs,
        reason: result.reason,
      });
      return;
    }
    res.json({ pose: result.pose });
  } catch (err) {
    if (err instanceof PoseServiceError) {
      if (err.status === 429) {
        // Safety net: the service normally returns "pending" for 429, but if
        // one slips through, never surface it to the client as a failure.
        const retryAfterMs = err.retryAfterMs ?? 2_000;
        res.setHeader(
          "Retry-After",
          String(Math.max(1, Math.ceil(retryAfterMs / 1000))),
        );
        res.status(202).json({
          status: "pending",
          retryAfterMs,
          reason: "rate_limited",
        });
        return;
      }
      if (err.retryAfterMs !== undefined) {
        res.setHeader("Retry-After", String(Math.max(1, Math.ceil(err.retryAfterMs / 1000))));
      }
      const code =
        err.status === 503
          ? "SIGNBRIDGE_UNAVAILABLE"
          : err.status === 504
            ? "SIGNBRIDGE_TIMEOUT"
            : "SIGNBRIDGE_ERROR";
      res.status(err.status).json({
        error: { code, message: err.message },
        source: "pose",
        retryAfterMs: err.retryAfterMs ?? null,
      });
      return;
    }
    res.status(500).json({
      error: { code: "POSE_ERROR", message: "Could not prepare the 2D sign" },
    });
  }
};

export const sendMessageHandler = [
  validate({ body: sendSchema }),
  async (req: Request, res: Response): Promise<void> => {
    const orgId = req.auth!.orgId;
    const sessionId = paramId(req);

    // The sender is derived from the authenticated role so a Deaf user cannot
    // impersonate staff (and trigger a text-to-sign animation) over REST.
    const expectedSender = req.auth!.role === "DEAF_USER" ? "USER" : "STAFF";
    if (req.body.sender !== expectedSender) {
      res.status(403).json({ error: "Sender does not match your role" });
      return;
    }

    // Persist immediately (animation initialised to "pending" when eligible).
    const message = await sendMessage(orgId, sessionId, req.body);
    const msg = message as IMessage;

    // Broadcast the text message immediately — never blocked by generation.
    try {
      const io = getIO();
      const serialized = serializeMessage(msg);
      const sessionRoomId = sessionRoom(sessionId);
      io.of(NAMESPACE).to(sessionRoomId).emit(S2C_STAFF.MESSAGE_NEW, serialized);
      if (msg.sender === "STAFF") {
        io.of(NAMESPACE).to(sessionRoomId).emit(S2C_MOBILE.STAFF_MESSAGE, serialized);
      }
      if (
        msg.sender === "USER" &&
        msg.confidence !== undefined &&
        msg.confidence < 0.6
      ) {
        io.of(NAMESPACE).to(orgTellersRoom(String(orgId))).emit(S2C_STAFF.TRANSLATION_LOW, {
          sessionId,
          confidence: msg.confidence,
        });
      }
    } catch {
      // Non-fatal: REST response still succeeds even if realtime broadcast fails.
    }

    // Async animation generation (never blocks delivery). Fire-and-forget.
    if (msg.animation?.status === "pending") {
      void enqueueAnimationJob(msg._id.toString(), sessionId, msg.text);
    }

    res.status(201).json({ message: msg });
  },
];

// ---------------------------------------------------------------------------
// Animation streaming (session-scoped, unguessable, not public)
// ---------------------------------------------------------------------------

const MP4_MEDIA_TYPE = "video/mp4";

function streamFile(filePath: string, start: number, end: number): fs.ReadStream {
  const size = fs.statSync(filePath).size;
  const chunkSize = end - start + 1;
  const stream = fs.createReadStream(filePath, { start, end, highWaterMark: 1024 * 1024 });
  stream.on("open", () => {});
  return stream;
}

export const animationStreamHandler = async (req: Request, res: Response): Promise<void> => {
  const sessionId = paramId(req);
  const messageId = paramId(req, "messageId");

  // Session-scoped media: the caller must belong to the session's org, and a
  // Deaf user may only stream their own session's animations.
  const session = await getSessionById(req.auth!.orgId, sessionId).catch(() => null);
  if (!session) {
    res.status(404).json({ error: "Animation not found" });
    return;
  }
  if (
    req.auth!.role === "DEAF_USER" &&
    session.deafUser.toString() !== String(req.auth!.sub)
  ) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  const message = (await (Message as any).findOne({
    _id: messageId,
    session: sessionId,
  })) as unknown as IMessage | null;
  if (!message) {
    res.status(404).json({ error: "Animation not found" });
    return;
  }
  if (message.sender !== "STAFF") {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const a = message.animation as IAnimation | null;
  if (!a || a.status !== "ready" || !a.url) {
    res.status(404).json({ error: "Animation not ready" });
    return;
  }

  const filePath = resolveVideoPath(messageId);
  if (!filePath) {
    res.status(404).json({ error: "Video file not found" });
    return;
  }
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: "Video file not found on disk" });
    return;
  }

  const stat = fs.statSync(filePath);
  const range = req.headers.range;
  if (range) {
    const parts = range.replace(/bytes=/, "").split("-");
    const start = parts[0] ? parseInt(parts[0], 10) : 0;
    const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
    const chunkSize = end - start + 1;
    const stream = streamFile(filePath, start, end);
    res.writeHead(206, {
      "Content-Type": MP4_MEDIA_TYPE,
      "Content-Range": `bytes ${start}-${end}/${stat.size}`,
      "Content-Length": chunkSize,
      "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=3600",
    });
    stream.pipe(res);
    return;
  }

  res.writeHead(200, {
    "Content-Type": MP4_MEDIA_TYPE,
    "Content-Length": stat.size,
    "Accept-Ranges": "bytes",
    "Cache-Control": "public, max-age=3600",
  });
  fs.createReadStream(filePath).pipe(res);
};

// ---------------------------------------------------------------------------
// Manual retry + status
// ---------------------------------------------------------------------------

export const retryAnimationHandler = async (req: Request, res: Response): Promise<void> => {
  const sessionId = paramId(req);
  const messageId = paramId(req, "messageId");
  const session = await getSessionById(req.auth!.orgId, sessionId).catch(() => null);
  if (!session) { res.status(404).json({ error: "Message not found" }); return; }
  if (
    req.auth!.role === "DEAF_USER" &&
    session.deafUser.toString() !== String(req.auth!.sub)
  ) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const message = (await (Message as any).findOne({
    _id: messageId,
    session: sessionId,
  })) as unknown as IMessage | null;
  if (!message) { res.status(404).json({ error: "Message not found" }); return; }

  if (!isVideoRenderingEnabled()) {
    // The 2D avatar uses /pose; no MP4 job would ever run for this message.
    res.status(409).json({ error: "Video rendering is disabled; use the 2D pose instead." });
    return;
  }

  const a = message.animation as IAnimation | undefined;
  const retryable = !a || ["failed", "retry", "pending", "skipped"].includes(a?.status ?? "");
  if (!retryable) {
    res.status(409).json({ error: `Cannot retry animation with status "${a?.status}"` });
    return;
  }

  const text = message.text;
  if (!text.trim()) {
    message.animation = { status: "skipped", url: null, durationMs: null, requestedAt: null, readyAt: null, error: null };
    await message.save();
    res.json({ message });
    return;
  }

  message.animation = { status: "retry", url: null, durationMs: null, requestedAt: new Date(), readyAt: null, error: null };
  await message.save();

  void enqueueAnimationJob(messageId, sessionId, text);

  res.json({ message, queued: true, hint: "message:animation will be emitted when complete" });
};

// ---------------------------------------------------------------------------
// Startup health probe + periodic retention cleanup (scheduled)
// ---------------------------------------------------------------------------

export async function probeAnimationServiceWrapper(): Promise<"up" | "down" | "disabled"> {
  const { probeAnimationService } = await import("../services/messageService.js");
  return probeAnimationService();
}

export { pruneOldVideos };
