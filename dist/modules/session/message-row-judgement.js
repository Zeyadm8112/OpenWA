"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.revokeSourceFor = void 0;
exports.judgeStoredRow = judgeStoredRow;
exports.outboxPayloadPredicate = outboxPayloadPredicate;
const message_entity_1 = require("../message/entities/message.entity");
const message_mutation_guard_1 = require("./message-mutation-guard");
const WWEBJS_ID_CHAT = /^(true|false)_([^_]+@(?:c\.us|g\.us|lid|broadcast|newsletter))_/;
const idNamedRef = (row, waMessageId) => {
    const named = row.engineRef ? null : WWEBJS_ID_CHAT.exec(waMessageId);
    if (!named)
        return null;
    const fromMe = named[1] === 'true';
    const chatId = named[2];
    if ((fromMe ? row.to : row.from) !== chatId || (row.author && !chatId.endsWith('@g.us')))
        return null;
    return { chatId, direction: fromMe ? message_entity_1.MessageDirection.OUTGOING : message_entity_1.MessageDirection.INCOMING, author: row.author };
};
async function judgeStoredRow(row, waMessageId, source, resolveLid) {
    const reason = await (0, message_mutation_guard_1.mutationTargetsForeignRowPersisted)(row, source, resolveLid);
    if (!reason)
        return { reason, moved: Boolean(row.engineRef) };
    const named = idNamedRef(row, waMessageId);
    if (named && !(await (0, message_mutation_guard_1.mutationTargetsForeignRowPersisted)(named, source, resolveLid))) {
        return { reason: null, moved: true };
    }
    return { reason, moved: false };
}
const revokeSourceFor = (ref) => ({
    kind: 'revoke',
    chatId: ref.chatId,
    fromMe: ref.direction === message_entity_1.MessageDirection.OUTGOING,
    author: ref.author ?? undefined,
});
exports.revokeSourceFor = revokeSourceFor;
const outboxPayloadToRef = (payload) => {
    const chatId = typeof payload.chatId === 'string' && payload.chatId.length > 0 ? payload.chatId : null;
    if (!chatId || typeof payload.fromMe !== 'boolean')
        return null;
    const author = typeof payload.author === 'string' && payload.author.length > 0
        ? payload.author
        : typeof payload.sender === 'string' && payload.sender.length > 0
            ? payload.sender
            : undefined;
    return {
        chatId,
        direction: payload.fromMe ? message_entity_1.MessageDirection.OUTGOING : message_entity_1.MessageDirection.INCOMING,
        author,
    };
};
function outboxPayloadPredicate(source, resolveLid, allowUnverifiedFallback = false, filed) {
    return async (payload, engineRef) => {
        if (engineRef)
            return (await (0, message_mutation_guard_1.mutationTargetsForeignRowPersisted)(engineRef, source, resolveLid)) === null;
        const ref = outboxPayloadToRef(payload);
        if (!ref)
            return allowUnverifiedFallback;
        if ((await (0, message_mutation_guard_1.mutationTargetsForeignRowPersisted)(ref, source, resolveLid)) === null)
            return true;
        return filed !== undefined && (await (0, message_mutation_guard_1.mutationTargetsForeignRowPersisted)(ref, filed, resolveLid)) === null;
    };
}
//# sourceMappingURL=message-row-judgement.js.map