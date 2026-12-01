"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.journalChatPurge = exports.chatPurgeKey = exports.KeptChatPurge = void 0;
exports.restoredChatPurge = restoredChatPurge;
class KeptChatPurge {
    key;
    sessionId;
    chatId;
    cutoff;
    since;
    steps;
    lane = 'purge';
    constructor(key, sessionId, chatId, cutoff, since, steps) {
        this.key = key;
        this.sessionId = sessionId;
        this.chatId = chatId;
        this.cutoff = cutoff;
        this.since = since;
        this.steps = steps;
    }
    bytes() {
        return this.chatId.length;
    }
    ageCapped() {
        return false;
    }
    retry() {
        return this.steps.purge(this);
    }
    lost(reason) {
        this.steps.released(this, reason);
    }
    dropped() {
        this.steps.released(this);
    }
}
exports.KeptChatPurge = KeptChatPurge;
const chatPurgeKey = (sessionId, chatId) => `${sessionId}:purge:${chatId}`;
exports.chatPurgeKey = chatPurgeKey;
const journalChatPurge = (record) => ({
    s: record.sessionId,
    c: record.chatId,
    u: record.cutoff,
    t: record.since,
});
exports.journalChatPurge = journalChatPurge;
function restoredChatPurge(value) {
    const v = value;
    if (!v || typeof v.s !== 'string' || typeof v.c !== 'string' || typeof v.u !== 'number' || typeof v.t !== 'number') {
        return undefined;
    }
    return { sessionId: v.s, chatId: v.c, cutoff: v.u, since: v.t };
}
//# sourceMappingURL=chat-purge-record.js.map