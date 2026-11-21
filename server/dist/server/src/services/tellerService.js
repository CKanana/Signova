import { Teller } from "../models/teller.js";
import { NotFoundError, ConflictError, BadRequestError } from "../utils/errors.js";
export async function listTellers(orgId) {
    return Teller.find({ organization: orgId }).sort({ counterNumber: 1 });
}
export async function getTeller(orgId, tellerId) {
    const teller = await Teller.findOne({ _id: tellerId, organization: orgId });
    if (!teller)
        throw new NotFoundError("Teller not found");
    return teller;
}
export async function getTellerByPairingCode(orgId, pairingCode) {
    return Teller.findOne({ organization: orgId, pairingCode: pairingCode.toUpperCase() });
}
export async function createTeller(orgId, data) {
    const existing = await Teller.findOne({ organization: orgId, pairingCode: data.pairingCode.toUpperCase() });
    if (existing)
        throw new ConflictError("Pairing code already in use");
    return Teller.create({ ...data, pairingCode: data.pairingCode.toUpperCase(), organization: orgId });
}
export async function updateTeller(orgId, tellerId, updates) {
    const teller = await Teller.findOneAndUpdate({ _id: tellerId, organization: orgId }, updates, { new: true });
    if (!teller)
        throw new NotFoundError("Teller not found");
    return teller;
}
export async function updateTellerAvailability(orgId, tellerId, status) {
    const teller = await Teller.findOne({ _id: tellerId, organization: orgId });
    if (!teller)
        throw new NotFoundError("Teller not found");
    if (status === "BUSY") {
        // Explicit availability change: only a free counter can be marked BUSY.
        if (teller.status !== "FREE") {
            throw new ConflictError("Teller is currently in a session");
        }
        teller.status = "BUSY";
        await teller.save();
        return teller;
    }
    if (teller.status === "BUSY") {
        throw new BadRequestError("Finish or end the active session before changing availability.");
    }
    const updated = await Teller.findOneAndUpdate({ _id: tellerId, organization: orgId }, { $set: { status } }, { new: true });
    if (!updated)
        throw new NotFoundError("Teller not found");
    return updated;
}
