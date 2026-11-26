import { Organization } from "../../models/organization.js";
import { User } from "../../models/user.js";
import { Teller } from "../../models/teller.js";
import { Session } from "../../models/session.js";
import { AuditLog } from "../../models/auditLog.js";
import { NotFoundError, BadRequestError, ConflictError, ForbiddenError } from "../../utils/errors.js";
import type { Types } from "mongoose";
import type { Role, TellerStatus, AdminUserSummary } from "../../../../shared/types/translation.js";
import { createInvitation } from "../services/invitationService.js";
import { expireStaleSessions } from "../../services/sessionService.js";

/** Admin API teller shape. The portal addresses counters by `id`. */
export interface AdminTeller {
  id: string;
  /** Retained for older clients/tests that addressed counters by `_id`. */
  _id: string;
  organization: string;
  name: string;
  serviceLabel: string;
  serviceDesk: string;
  counterNumber: string;
  pairingCode: string;
  staffUser?: string;
  status: TellerStatus;
  createdAt: string;
  updatedAt: string;
}

export interface AdminAuditEntry {
  id: string;
  organization?: string;
  action: string;
  actor: { id: string; name: string } | null;
  target?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  meta?: Record<string, unknown> | null;
  createdAt: string;
}

function isValidObjectId(id: string): boolean {
  return typeof id === "string" && /^[0-9a-fA-F]{24}$/.test(id);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function serializeTeller(t: any): AdminTeller {
  return {
    id: t._id.toString(),
    _id: t._id.toString(),
    organization: t.organization.toString(),
    name: t.name,
    serviceLabel: t.serviceLabel ?? "",
    serviceDesk: t.serviceDesk,
    counterNumber: t.counterNumber,
    pairingCode: t.pairingCode,
    staffUser: t.staffUser ? t.staffUser.toString() : undefined,
    status: t.status,
    createdAt: t.createdAt ? new Date(t.createdAt).toISOString() : new Date().toISOString(),
    updatedAt: t.updatedAt ? new Date(t.updatedAt).toISOString() : new Date().toISOString(),
  };
}

/** Admin service — org-scoped queries and mutations. */
export async function getOrganization(orgId: string | Types.ObjectId) {
  if (typeof orgId === "string" && !orgId.match(/^[0-9a-fA-F]{24}$/)) {
    throw new NotFoundError("Organization not found");
  }
  const org = await Organization.findById(orgId);
  if (!org) throw new NotFoundError("Organization not found");
  return org;
}

export async function listStaff(
  orgId: string | Types.ObjectId,
  opts: {
    page?: number;
    pageSize?: number;
    search?: string;
    role?: "STAFF" | "ADMIN";
    onlyActive?: boolean;
    onlyInactive?: boolean;
    onlyPending?: boolean;
  } = {}
): Promise<{ items: AdminUserSummary[]; total: number }> {
  const filter: Record<string, unknown> = { organization: orgId, role: { $in: ["STAFF", "ADMIN"] } };
  if (opts.onlyActive) filter.isActive = true;
  if (opts.onlyInactive) filter.isActive = false;
  if (opts.onlyPending) filter.isActive = false;
  if (opts.search) {
    const q = new RegExp(opts.search, "i");
    filter.$or = [{ name: q }, { email: q }];
  }
  const page = opts.page ?? 1;
  const pageSize = opts.pageSize ?? 50;
  const skip = (page > 0 ? page - 1 : 0) * pageSize;
  const [docs, total] = await Promise.all([
    User.find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize),
    User.countDocuments(filter),
  ]);
  const items: AdminUserSummary[] = docs.map((u) => ({
    id: u._id.toString(),
    organization: u.organization.toString(),
    role: u.role,
    name: u.name,
    email: u.email ?? undefined,
    avatar: u.avatar ?? undefined,
    twoFactorEnabled: u.twoFactorEnabled,
    twoFactorConfirmedAt: u.twoFactorConfirmedAt?.toISOString(),
    isActive: u.isActive,
    createdAt: u.createdAt.toISOString(),
  }));
  return { items, total };
}

export async function getStaff(
  orgId: string | Types.ObjectId,
  userId: string
): Promise<AdminUserSummary | null> {
  const user = await User.findOne({ _id: userId, organization: orgId, role: { $in: ["STAFF", "ADMIN"] } });
  if (!user) return null;
  return {
    id: user._id.toString(),
    organization: user.organization.toString(),
    role: user.role,
    name: user.name,
    email: user.email ?? undefined,
    avatar: user.avatar ?? undefined,
    twoFactorEnabled: user.twoFactorEnabled,
    twoFactorConfirmedAt: user.twoFactorConfirmedAt?.toISOString(),
    isActive: user.isActive,
    createdAt: user.createdAt.toISOString(),
  };
}

export async function createStaff(
  orgId: string | Types.ObjectId,
  data: { name: string; email: string; phone?: string; role: Role },
  currentUserId: string,
  req: import("express").Request
): Promise<{ user: any; invitation?: import("../services/invitationService.js").InvitationResult }> {
  if (data.role === "ADMIN") {
    const currentAdmin = await User.findOne({
      _id: currentUserId,
      organization: orgId,
      role: "ADMIN",
      isActive: true,
    });
    if (!currentAdmin) {
      throw new ForbiddenError("Only an existing administrator can create another administrator");
    }
  }

  const result = await createInvitation(orgId, currentUserId, {
    name: data.name,
    email: data.email,
    phone: data.phone,
    role: data.role,
  }, req);

  await recordAdminAudit("STAFF_CREATE", orgId, currentUserId, result.id, req);

  return { user: result.user, invitation: result };
}

export async function updateStaff(
  orgId: string | Types.ObjectId,
  userId: string,
  updates: Partial<{ name: string; email: string; phone: string; role: Role }>,
  currentUserId: string,
  req: import("express").Request
): Promise<AdminUserSummary> {
  if (updates.role) {
    const target = await User.findOne({
      _id: userId,
      organization: orgId,
      role: { $in: ["STAFF", "ADMIN"] },
    });
    if (!target) throw new NotFoundError("Staff user not found");
    const currentAdmin = await User.findOne({
      _id: currentUserId,
      organization: orgId,
      role: "ADMIN",
    });
    if (!currentAdmin) throw new ForbiddenError("Insufficient privileges");
    const isSelf = target._id.toString() === currentUserId;
    const adminCount = await User.countDocuments({ organization: orgId, role: "ADMIN" });
    if (isSelf && target.role === "ADMIN" && updates.role !== "ADMIN") {
      throw new ForbiddenError("You cannot demote yourself from administrator");
    }
    if (!currentAdmin) throw new ForbiddenError("Only administrators may change roles");
    if (target.role === "ADMIN" && updates.role === "STAFF" && adminCount <= 1) {
      throw new ForbiddenError("At least one administrator must remain");
    }
  }
  const user = await User.findOneAndUpdate(
    { _id: userId, organization: orgId, role: { $in: ["STAFF", "ADMIN"] } },
    updates,
    { new: true }
  );
  if (!user) throw new NotFoundError("Staff user not found");
  await recordAdminAudit("STAFF_UPDATE", orgId, currentUserId, user._id.toString(), req);
  return {
    id: user._id.toString(),
    organization: user.organization.toString(),
    role: user.role,
    name: user.name,
    email: user.email ?? undefined,
    avatar: user.avatar ?? undefined,
    twoFactorEnabled: user.twoFactorEnabled,
    twoFactorConfirmedAt: user.twoFactorConfirmedAt?.toISOString(),
    isActive: user.isActive,
    createdAt: user.createdAt.toISOString(),
  };
}

export async function setStaffActive(
  orgId: string | Types.ObjectId,
  userId: string,
  active: boolean,
  currentUserId: string,
  req: import("express").Request
): Promise<AdminUserSummary> {
  const user = await User.findOneAndUpdate(
    { _id: userId, organization: orgId, role: { $in: ["STAFF", "ADMIN"] } },
    { isActive: active },
    { new: true }
  );
  if (!user) throw new NotFoundError("Staff user not found");

  if (!active) {
    const targetRole = await User.findById(userId).select("role").lean();
    if (targetRole?.role === "ADMIN") {
      const remainingAdmins = await User.countDocuments({
        organization: orgId,
        role: "ADMIN",
        isActive: true,
      });
      if (remainingAdmins <= 1) {
        throw new ForbiddenError("At least one active administrator must remain");
      }
    }
    if (userId === currentUserId) {
      throw new ForbiddenError("You cannot deactivate your own account");
    }
  }

  await recordAdminAudit(
    active ? "STAFF_ACTIVATE" : "STAFF_DEACTIVATE",
    orgId,
    currentUserId,
    user._id.toString(),
    req
  );

  return {
    id: user._id.toString(),
    organization: user.organization.toString(),
    role: user.role,
    name: user.name,
    email: user.email ?? undefined,
    avatar: user.avatar ?? undefined,
    twoFactorEnabled: user.twoFactorEnabled,
    twoFactorConfirmedAt: user.twoFactorConfirmedAt?.toISOString(),
    isActive: user.isActive,
    createdAt: user.createdAt.toISOString(),
  };
}

export async function resetStaff2FA(
  orgId: string | Types.ObjectId,
  userId: string,
  currentUserId: string,
  req: import("express").Request
): Promise<void> {
  const user = await User.findOne({
    _id: userId,
    organization: orgId,
    role: { $in: ["STAFF", "ADMIN"] },
  });
  if (!user) throw new NotFoundError("User not found");
  const { resetTwoFactor } = await import("../../services/authService.js");
  await resetTwoFactor(userId, currentUserId, req);
}

export async function recordAdminAudit(
  action: string,
  organization: unknown,
  actor: unknown,
  target?: string,
  req?: import("express").Request
): Promise<void> {
  try {
    await AuditLog.create({
      action,
      organization,
      actor,
      target,
      ip: req?.ip,
      userAgent: req?.headers?.["user-agent"],
    });
  } catch (err) {
    console.error("[audit] failed to record admin event", action, (err as Error).message);
  }
}

export async function listTellers(
  orgId: string | Types.ObjectId,
  opts: {
    page?: number;
    pageSize?: number;
    status?: TellerStatus;
    search?: string;
  } = {}
): Promise<{ items: AdminTeller[]; total: number }> {
  const filter: Record<string, unknown> = { organization: orgId };
  if (opts.status) filter.status = opts.status;
  if (opts.search) {
    const q = new RegExp(escapeRegex(opts.search), "i");
    filter.$or = [{ name: q }, { serviceDesk: q }, { counterNumber: q }, { pairingCode: q }];
  }
  const page = opts.page ?? 1;
  const pageSize = opts.pageSize ?? 100;
  const skip = (page > 0 ? page - 1 : 0) * pageSize;
  const [docs, total] = await Promise.all([
    Teller.find(filter).sort({ counterNumber: 1 }).skip(skip).limit(pageSize),
    Teller.countDocuments(filter),
  ]);
  return { items: docs.map(serializeTeller), total };
}

export async function getTeller(orgId: string | Types.ObjectId, tellerId: string): Promise<AdminTeller> {
  if (!isValidObjectId(tellerId)) throw new NotFoundError("Teller not found");
  const teller = await Teller.findOne({ _id: tellerId, organization: orgId });
  if (!teller) throw new NotFoundError("Teller not found");
  return serializeTeller(teller);
}

export async function createTeller(
  orgId: string | Types.ObjectId,
  data: {
    name: string;
    serviceLabel?: string;
    serviceDesk: string;
    counterNumber: string;
    staffUser?: string;
    pairingCode?: string;
  },
  currentUserId: string,
  req: import("express").Request
): Promise<AdminTeller> {
  if (data.staffUser) {
    if (!isValidObjectId(data.staffUser)) throw new NotFoundError("Staff user not found");
    const staff = await User.findOne({
      _id: data.staffUser,
      organization: orgId,
      role: { $in: ["STAFF", "ADMIN"] },
    });
    if (!staff) throw new NotFoundError("Staff user not found");
  }
  const existing = await Teller.findOne({
    organization: orgId,
    pairingCode: data.pairingCode?.toUpperCase(),
  });
  if (existing) throw new ConflictError("Pairing code already in use");
  const teller = await Teller.create({
    ...data,
    pairingCode: data.pairingCode?.toUpperCase() ?? `TMP${Date.now()}`,
    organization: orgId,
  });
  await recordAdminAudit("TELLER_CREATE", orgId, currentUserId, teller._id.toString(), req);
  return serializeTeller(teller);
}

export async function updateTeller(
  orgId: string | Types.ObjectId,
  tellerId: string,
  updates: Partial<{
    name: string;
    serviceLabel: string;
    serviceDesk: string;
    counterNumber: string;
    staffUser: string | null;
  }>,
  currentUserId: string,
  req: import("express").Request
): Promise<AdminTeller> {
  if (!isValidObjectId(tellerId)) throw new NotFoundError("Teller not found");
  const updateData: any = {};
  const unsetData: Record<string, 1> = {};

  // Copy scalar fields only — never pass raw empty strings to Mongoose ObjectId fields
  if ("name" in updates && updates.name !== undefined) updateData.name = updates.name;
  if ("serviceLabel" in updates && updates.serviceLabel !== undefined) updateData.serviceLabel = updates.serviceLabel;
  if ("serviceDesk" in updates && updates.serviceDesk !== undefined) updateData.serviceDesk = updates.serviceDesk;
  if ("counterNumber" in updates && updates.counterNumber !== undefined) updateData.counterNumber = updates.counterNumber;

  if ("staffUser" in updates) {
    const su = updates.staffUser;
    if (!su || su === "") {
      // Explicit unassign — remove the field
      unsetData.staffUser = 1;
    } else {
      if (!isValidObjectId(su)) throw new NotFoundError("Staff user not found");
      const staff = await User.findOne({
        _id: su,
        organization: orgId,
        role: { $in: ["STAFF", "ADMIN"] },
      });
      if (!staff) throw new NotFoundError("Staff user not found");
      updateData.staffUser = su;
    }
  }

  const query: any = Object.keys(unsetData).length > 0
    ? { $set: updateData, $unset: unsetData }
    : { $set: updateData };

  const teller = await Teller.findOneAndUpdate(
    { _id: tellerId, organization: orgId },
    query,
    { new: true }
  );
  if (!teller) throw new NotFoundError("Teller not found");
  await recordAdminAudit("TELLER_UPDATE", orgId, currentUserId, teller._id.toString(), req);
  return serializeTeller(teller);
}

export async function setTellerStatus(
  orgId: string | Types.ObjectId,
  tellerId: string,
  status: TellerStatus,
  currentUserId: string,
  req: import("express").Request
): Promise<AdminTeller> {
  if (!isValidObjectId(tellerId)) throw new NotFoundError("Teller not found");
  const current = await Teller.findOne({ _id: tellerId, organization: orgId });
  if (!current) throw new NotFoundError("Teller not found");

  if (current.status === "BUSY" && status === "FREE") {
    throw new BadRequestError("Busy teller cannot be freed directly.");
  }

  const session = await Session.findOne({
    organization: orgId,
    teller: tellerId,
    status: { $in: ["CONNECTING", "ACTIVE"] },
  });
  if (session && status !== "BUSY") {
    throw new BadRequestError(
      "Cannot change teller status while they have an active session. Deactivate the session first."
    );
  }
  if (status === "FREE") {
    const counts = await Session.countDocuments({
      organization: orgId,
      teller: tellerId,
      status: { $in: ["CONNECTING", "ACTIVE"] },
    });
    if (counts > 0) {
      throw new BadRequestError("Teller has active sessions and cannot be reassigned to free.");
    }
  }
  const teller = await Teller.findOneAndUpdate(
    { _id: tellerId, organization: orgId },
    { status },
    { new: true }
  );
  if (!teller) throw new NotFoundError("Teller not found");
  await recordAdminAudit(`TELLER_${status}`, orgId, currentUserId, teller._id.toString(), req);
  return serializeTeller(teller);
}

export async function assignStaffToTeller(
  orgId: string | Types.ObjectId,
  tellerId: string,
  staffUserId: string | null | undefined,
  currentUserId: string,
  req: import("express").Request
): Promise<AdminTeller> {
  if (!isValidObjectId(tellerId)) throw new NotFoundError("Teller not found");
  const teller = await Teller.findOne({ _id: tellerId, organization: orgId });
  if (!teller) throw new NotFoundError("Teller not found");

  // Abandoned sessions (never ended) must not block reassignment forever.
  await expireStaleSessions(teller._id);

  const session = await Session.findOne({
    organization: orgId,
    teller: tellerId,
    status: { $in: ["CONNECTING", "ACTIVE"] },
  });
  if (session) {
    throw new BadRequestError(
      "This teller has an active session and cannot be assigned. Free the session first."
    );
  }

  if (!staffUserId || staffUserId === "") {
    return updateTeller(orgId, tellerId, { staffUser: null }, currentUserId, req);
  }

  if (typeof staffUserId === "string" && !staffUserId.match(/^[0-9a-fA-F]{24}$/)) {
    throw new NotFoundError("Staff user not found");
  }

  const user = await User.findOne({
    _id: staffUserId,
    organization: orgId,
    role: { $in: ["STAFF", "ADMIN"] },
  });
  if (!user) throw new NotFoundError("Staff user not found");

  return updateTeller(orgId, tellerId, { staffUser: staffUserId }, currentUserId, req);
}

export async function listSessions(
  orgId: string | Types.ObjectId,
  opts: { tellerId?: string; status?: string; page?: number; pageSize?: number }
): Promise<{ items: any[]; total: number }> {
  const filter: Record<string, unknown> = { organization: orgId };
  if (opts.tellerId) filter.teller = opts.tellerId;
  if (opts.status) filter.status = opts.status;
  const page = opts.page ?? 1;
  const pageSize = opts.pageSize ?? 100;
  const skip = (page > 0 ? page - 1 : 0) * pageSize;
  const [docs, total] = await Promise.all([
    Session.find(filter)
      .populate("teller", "name serviceDesk counterNumber status")
      .populate("deafUser", "name")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageSize),
    Session.countDocuments(filter),
  ]);

  // Serialize to the shape the admin portal expects.
  const items = docs.map((s) => {
    const t = s.teller as any;
    const d = s.deafUser as any;
    return {
      id: s._id.toString(),
      organization: s.organization.toString(),
      teller: t && typeof t === "object" && t._id
        ? { id: t._id.toString(), name: t.name ?? "Counter", status: t.status }
        : null,
      deafUser: d && typeof d === "object" && d._id
        ? { id: d._id.toString(), name: d.name ?? "Deaf user" }
        : null,
      method: s.method,
      status: s.status,
      pairingCode: s.pairingCode,
      startedAt: s.startedAt.toISOString(),
      endedAt: s.endedAt ? s.endedAt.toISOString() : undefined,
      endReason: s.endReason,
      messageCount: s.messageCount,
      createdAt: s.createdAt ? (s.createdAt as Date).toISOString() : s.startedAt.toISOString(),
    };
  });

  return { items, total };
}

export async function getSession(orgId: string | Types.ObjectId, sessionId: string) {
  const s = await Session.findOne({ _id: sessionId, organization: orgId })
    .populate("teller", "name serviceDesk counterNumber status")
    .populate("deafUser", "name");
  if (!s) throw new NotFoundError("Session not found");
  const t = s.teller as any;
  const d = s.deafUser as any;
  return {
    id: s._id.toString(),
    organization: s.organization.toString(),
    teller: t && typeof t === "object" && t._id
      ? { id: t._id.toString(), name: t.name ?? "Counter", status: t.status }
      : null,
    deafUser: d && typeof d === "object" && d._id
      ? { id: d._id.toString(), name: d.name ?? "Deaf user" }
      : null,
    method: s.method,
    status: s.status,
    pairingCode: s.pairingCode,
    startedAt: s.startedAt.toISOString(),
    endedAt: s.endedAt ? s.endedAt.toISOString() : undefined,
    endReason: s.endReason,
    messageCount: s.messageCount,
    createdAt: s.createdAt ? (s.createdAt as Date).toISOString() : s.startedAt.toISOString(),
  };
}

export async function listAuditLogs(
  orgId: string | Types.ObjectId,
  opts: {
    action?: string;
    actor?: string;
    target?: string;
    from?: string;
    to?: string;
    page?: number;
    pageSize?: number;
  }
): Promise<{ items: AdminAuditEntry[]; total: number }> {
  const filter: Record<string, unknown> = { organization: orgId };
  if (opts.action) filter.action = opts.action;
  if (opts.actor) filter.actor = opts.actor;
  if (opts.target) filter.target = opts.target;
  if (opts.from || opts.to) {
    const range: Record<string, Date> = {};
    if (opts.from) range.$gte = new Date(opts.from);
    if (opts.to) range.$lte = new Date(opts.to);
    filter.at = range;
  }
  const page = opts.page ?? 1;
  const pageSize = opts.pageSize ?? 100;
  const skip = (page > 0 ? page - 1 : 0) * pageSize;
  const [docs, total] = await Promise.all([
    AuditLog.find(filter)
      .populate("actor", "name")
      .sort({ at: -1 })
      .skip(skip)
      .limit(pageSize),
    AuditLog.countDocuments(filter),
  ]);
  const items: AdminAuditEntry[] = docs.map((log: any) => {
    const actor = log.actor;
    const hasActor = actor && typeof actor === "object" && actor._id;
    return {
      id: log._id.toString(),
      organization: log.organization ? log.organization.toString() : undefined,
      action: log.action,
      actor: hasActor
        ? { id: actor._id.toString(), name: actor.name ?? "Unknown user" }
        : actor
          ? { id: actor.toString(), name: "Unknown user" }
          : null,
      target: log.target ?? null,
      ip: log.ip ?? null,
      userAgent: log.userAgent ?? null,
      meta: log.meta ?? null,
      createdAt: (log.at ?? new Date()).toISOString(),
    };
  });
  return { items, total };
}
