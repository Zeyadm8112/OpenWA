"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ParkedChange = exports.slotNames = void 0;
exports.journalChange = journalChange;
exports.restoredChange = restoredChange;
const slotNames = (slots) => [
    slots.revoke && 'revoke',
    slots.edit && 'edit',
    slots.reactions?.size && 'reactions',
    slots.acks?.acks.size && 'acks',
].filter((name) => typeof name === 'string');
exports.slotNames = slotNames;
class ParkedChange {
    sessionId;
    waMessageId;
    engine;
    since;
    steps;
    key;
    lane = 'change';
    slots = {};
    size = 0;
    restored = false;
    constructor(sessionId, waMessageId, engine, since, steps, key = `${sessionId}:${waMessageId}`) {
        this.sessionId = sessionId;
        this.waMessageId = waMessageId;
        this.engine = engine;
        this.since = since;
        this.steps = steps;
        this.key = key;
    }
    bytes() {
        return this.size;
    }
    measure() {
        const { revoke, edit, reactions, acks } = this.slots;
        this.size =
            this.waMessageId.length +
                JSON.stringify([revoke, edit, reactions && [...reactions], acks && { ...acks, acks: [...acks.acks] }]).length;
    }
    ageCapped() {
        return (0, exports.slotNames)(this.slots).some(name => name !== 'revoke');
    }
    expendable() {
        const names = (0, exports.slotNames)(this.slots);
        return names.length > 0 && names.every(name => name === 'acks');
    }
    empty() {
        return (0, exports.slotNames)(this.slots).length === 0;
    }
    prepare() {
        return this.steps.outbox(this);
    }
    async retry() {
        await this.steps.apply(this);
        this.measure();
        return this.empty();
    }
    lost(reason) {
        this.steps.released(this, reason);
    }
    dropped() {
        this.steps.released(this);
    }
}
exports.ParkedChange = ParkedChange;
function journalChange(record) {
    const { revoke, edit, reactions, acks } = record.slots;
    return {
        s: record.sessionId,
        m: record.waMessageId,
        t: record.since,
        revoke: revoke && { ...revoke, outboxSettled: undefined },
        edit: edit && { ...edit, outboxSettled: undefined },
        reactions: reactions?.size ? [...reactions] : undefined,
        acks: acks && { ...acks, acks: [...acks.acks] },
    };
}
function restoredChange(value) {
    const v = value;
    if (!v || typeof v.s !== 'string' || typeof v.m !== 'string' || typeof v.t !== 'number')
        return undefined;
    const slots = {};
    if (v.revoke)
        slots.revoke = v.revoke;
    if (v.edit)
        slots.edit = v.edit;
    if (Array.isArray(v.reactions) && v.reactions.length)
        slots.reactions = new Map(v.reactions);
    if (v.acks && Array.isArray(v.acks.acks))
        slots.acks = { ...v.acks, acks: new Map(v.acks.acks) };
    return (0, exports.slotNames)(slots).length ? { sessionId: v.s, waMessageId: v.m, since: v.t, slots } : undefined;
}
//# sourceMappingURL=message-change-park.js.map