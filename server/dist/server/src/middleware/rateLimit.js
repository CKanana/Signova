import { createHash } from "node:crypto";
import rateLimit from "express-rate-limit";
import { TooManyRequestsError } from "../utils/errors.js";
import { config } from "../config/env.js";
/**
 * Key authenticated traffic by the bearer token rather than the client IP.
 * A single public/NAT address (a bank branch, a mobile carrier) can carry many
 * Deaf-user devices; an IP-keyed limit would reject all of them at once. The
 * token is hashed so raw credentials never become limiter keys.
 */
function apiKeyGenerator(req) {
    const header = req.headers.authorization;
    if (header?.startsWith("Bearer ")) {
        const digest = createHash("sha256").update(header.slice(7)).digest("hex");
        return `token:${digest.slice(0, 32)}`;
    }
    return `ip:${req.ip ?? "unknown"}`;
}
/**
 * Strict limiter for authentication endpoints (login + 2FA verify).
 * Disabled in test mode so the integration suite can exercise the full
 * auth flow without tripping the limit.
 */
export const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: config.isProduction ? 10 : 10000,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => config.env === "test",
    handler: () => {
        throw new TooManyRequestsError("Too many authentication attempts. Try again later.");
    },
});
/** General limiter for the rest of the API. */
export const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    // Per authenticated device, not per public IP. 300 was low enough that one
    // chat session with animation/pose requests could lock a user out for 15
    // minutes. Test traffic is not limited.
    max: 3000,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: apiKeyGenerator,
    skip: () => config.env === "test",
    handler: (req, res) => {
        const resetTime = req.rateLimit?.resetTime;
        const retryAfterSeconds = resetTime
            ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000))
            : Math.ceil(15 * 60);
        res.setHeader("Retry-After", String(retryAfterSeconds));
        res.setHeader("X-Signova-RateLimit-Source", "api");
        res.status(429).json({
            error: {
                code: "RATE_LIMITED",
                message: "Too many requests. Please try again shortly.",
            },
            source: "api",
            retryAfterMs: retryAfterSeconds * 1000,
        });
    },
});
/**
 * Password-recovery limiters. Separate from the login limiter because the
 * traffic profile differs: forgot-password is prone to enumeration abuse and
 * reset redemption to brute force. Limits are per-IP and generous enough
 * that a shared institutional network isn't locked out. Disabled in test
 * mode (consistent with authLimiter) so the suite can exercise the flow.
 */
export const forgotPasswordLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5, // per IP per 15 min
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => config.env === "test",
    handler: () => {
        throw new TooManyRequestsError("Too many password-reset requests. Try again later.");
    },
});
export const resetPasswordLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10, // per IP per 15 min
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => config.env === "test",
    handler: () => {
        throw new TooManyRequestsError("Too many attempts. Try again later.");
    },
});
export const inviteLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: config.isProduction ? 10 : 10000,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => config.env === "test",
    handler: () => {
        throw new TooManyRequestsError("Too many invitation attempts. Try again later.");
    },
});
export const inviteAcceptLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: config.isProduction ? 20 : 10000,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => config.env === "test",
    handler: () => {
        throw new TooManyRequestsError("Too many invitation attempts. Try again later.");
    },
});
