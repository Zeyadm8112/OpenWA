"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.journalKeptHistory = exports.KeptHistory = exports.journalKeptInbound = exports.keptInboundKey = exports.KeptInbound = exports.journalReceivedRow = exports.ReceivedRow = void 0;
exports.restoredReceivedRow = restoredReceivedRow;
exports.restoredKeptInbound = restoredKeptInbound;
exports.restoredKeptHistory = restoredKeptHistory;
class ReceivedRow {
    key;
    sessionId;
    row;
    direction;
    since;
    steps;
    lane = 'receive';
    size;
    constructor(key, sessionId, row, direction, since, steps) {
        this.key = key;
        this.sessionId = sessionId;
        this.row = row;
        this.direction = direction;
        this.since = since;
        this.steps = steps;
        this.size = JSON.stringify(row).length;
    }
    bytes() {
        return this.size;
    }
    ageCapped() {
        return true;
    }
    insertsMessages() {
        return true;
    }
    retry() {
        return this.steps.store(this);
    }
    lost(reason) {
        this.steps.released(this, reason);
    }
    dropped() {
        this.steps.released(this);
    }
}
exports.ReceivedRow = ReceivedRow;
const journalReceivedRow = (record) => ({
    s: record.sessionId,
    r: record.row,
    d: record.direction,
    t: record.since,
});
exports.journalReceivedRow = journalReceivedRow;
function restoredReceivedRow(value) {
    const v = value;
    if (!v || typeof v.s !== 'string' || typeof v.t !== 'number' || typeof v.r !== 'object' || v.r === null) {
        return undefined;
    }
    return { sessionId: v.s, row: v.r, direction: v.d === 'outgoing' ? 'outgoing' : 'incoming', since: v.t };
}
class KeptInbound {
    key;
    sessionId;
    messageId;
    raw;
    kind;
    targetId;
    since;
    steps;
    lane = 'receive';
    constructor(key, sessionId, messageId, raw, kind, targetId, since, steps) {
        this.key = key;
        this.sessionId = sessionId;
        this.messageId = messageId;
        this.raw = raw;
        this.kind = kind;
        this.targetId = targetId;
        this.since = since;
        this.steps = steps;
    }
    bytes() {
        return this.raw.length;
    }
    ageCapped() {
        return this.kind !== 'wipe';
    }
    pinned() {
        return this.kind === 'wipe';
    }
    expendable() {
        return this.kind === 'story' || this.kind === 'chat-state';
    }
    retry() {
        return this.steps.redeliver(this);
    }
    lost(reason) {
        this.steps.released(this, reason);
    }
    dropped() {
        this.steps.released(this);
    }
}
exports.KeptInbound = KeptInbound;
const keptInboundKey = (sessionId, id, kind, changeId) => kind === 'message'
    ? `${sessionId}:inbound:${id}`
    : kind === 'copy'
        ? `${sessionId}:copy:${id}`
        : kind === 'wipe'
            ? `${sessionId}:wipe`
            : kind === 'story' || kind === 'story-removal' || kind === 'forward'
                ? `${sessionId}:${kind}:${id}`
                : kind === 'chat-state'
                    ? `${sessionId}:chat-state:${id}:${changeId ?? ''}`
                    : `${sessionId}:copy-change:${id}:${changeId ?? ''}`;
exports.keptInboundKey = keptInboundKey;
const journalKeptInbound = (record) => ({
    s: record.sessionId,
    i: record.messageId,
    m: record.raw,
    ...(record.kind === 'message' ? {} : { c: record.kind }),
    ...(record.targetId ? { g: record.targetId } : {}),
    t: record.since,
});
exports.journalKeptInbound = journalKeptInbound;
function restoredKeptInbound(value) {
    const v = value;
    if (!v || typeof v.s !== 'string' || typeof v.i !== 'string' || typeof v.m !== 'string' || typeof v.t !== 'number') {
        return undefined;
    }
    const targetId = typeof v.g === 'string' ? v.g : undefined;
    const kinds = [
        'copy',
        'blank',
        'text',
        'remove',
        'wipe',
        'story',
        'story-removal',
        'forward',
        'chat-state',
    ];
    const kind = kinds.includes(v.c) ? v.c : 'message';
    return { sessionId: v.s, messageId: v.i, raw: v.m, kind, targetId, since: v.t };
}
class KeptHistory {
    key;
    sessionId;
    messages;
    since;
    steps;
    lane = 'history';
    size;
    constructor(key, sessionId, messages, since, steps) {
        this.key = key;
        this.sessionId = sessionId;
        this.messages = messages;
        this.since = since;
        this.steps = steps;
        this.size = JSON.stringify(messages).length;
    }
    bytes() {
        return this.size;
    }
    ageCapped() {
        return true;
    }
    expendable() {
        return true;
    }
    insertsMessages() {
        return true;
    }
    retry() {
        return this.steps.store(this);
    }
    lost(reason) {
        this.steps.released(this, reason);
    }
    dropped() {
        this.steps.released(this);
    }
}
exports.KeptHistory = KeptHistory;
const journalKeptHistory = (record) => ({
    s: record.sessionId,
    m: record.messages,
    t: record.since,
});
exports.journalKeptHistory = journalKeptHistory;
function restoredKeptHistory(value) {
    const v = value;
    if (!v || typeof v.s !== 'string' || !Array.isArray(v.m) || typeof v.t !== 'number')
        return undefined;
    return { sessionId: v.s, messages: v.m, since: v.t };
}
//# sourceMappingURL=received-row.js.map