"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SERIALIZED_MESSAGE_ID = void 0;
exports.userPart = userPart;
exports.parseWaId = parseWaId;
exports.isIndividualWid = isIndividualWid;
exports.isAddressableParticipant = isAddressableParticipant;
exports.toParticipantWid = toParticipantWid;
exports.toNeutralJid = toNeutralJid;
exports.isChannelJid = isChannelJid;
exports.chatKind = chatKind;
exports.messageIdInChat = messageIdInChat;
exports.authorOfMessageId = authorOfMessageId;
exports.messageIdByAuthor = messageIdByAuthor;
exports.rememberChatOfPage = rememberChatOfPage;
exports.chatOfPage = chatOfPage;
const DOMAIN_KINDS = new Map([
    ['c.us', 'user'],
    ['s.whatsapp.net', 'user'],
    ['lid', 'lid'],
    ['hosted', 'user'],
    ['hosted.lid', 'lid'],
    ['g.us', 'group'],
    ['newsletter', 'newsletter'],
    ['broadcast', 'broadcast'],
]);
function userPart(jid) {
    return jid.split('@')[0].split(':')[0];
}
function parseWaId(jid) {
    const raw = jid;
    const lower = jid.trim().toLowerCase();
    if (lower === 'status@broadcast') {
        return { kind: 'status', userPart: 'status', raw };
    }
    const at = lower.lastIndexOf('@');
    if (at === -1) {
        return { kind: 'unknown', userPart: lower, raw };
    }
    const domain = lower.slice(at + 1);
    const [local, device] = lower.slice(0, at).split(':');
    if (lower.indexOf('@') !== at || !local) {
        return { kind: 'unknown', userPart: '', raw };
    }
    const kind = DOMAIN_KINDS.get(domain) ?? 'unknown';
    return { kind, userPart: local, device, raw };
}
const NUMERIC_ID = /^\d{5,}$/;
function isIndividualWid(value) {
    const { kind, userPart } = parseWaId(value.trim());
    return (kind === 'user' || kind === 'lid') && NUMERIC_ID.test(userPart);
}
function isAddressableParticipant(value) {
    const trimmed = value.trim();
    return isIndividualWid(trimmed) || NUMERIC_ID.test(trimmed);
}
function toParticipantWid(value) {
    const trimmed = value.trim();
    if (NUMERIC_ID.test(trimmed))
        return `${trimmed}@c.us`;
    return isIndividualWid(trimmed) ? toNeutralJid(trimmed) : trimmed;
}
function toNeutralJid(jid, resolvePhone) {
    if (!jid) {
        return jid;
    }
    const parsed = parseWaId(jid);
    switch (parsed.kind) {
        case 'user':
            return `${parsed.userPart}@c.us`;
        case 'group':
            return `${parsed.userPart}@g.us`;
        case 'lid': {
            const phone = resolvePhone?.(jid);
            return phone ? `${phone}@c.us` : `${parsed.userPart}@lid`;
        }
        case 'status':
            return 'status@broadcast';
        case 'newsletter':
            return `${parsed.userPart}@newsletter`;
        case 'broadcast':
            return `${parsed.userPart}@broadcast`;
        default:
            return jid;
    }
}
function isChannelJid(jid) {
    return parseWaId(jid).kind === 'newsletter';
}
function chatKind(jid) {
    switch (parseWaId(jid).kind) {
        case 'user':
        case 'lid':
            return 'individual';
        case 'group':
            return 'group';
        case 'newsletter':
            return 'channel';
        case 'status':
            return 'status';
        case 'broadcast':
            return 'broadcast';
        default:
            return 'unknown';
    }
}
exports.SERIALIZED_MESSAGE_ID = /^(true|false)_([^_@]+@[^_@]+)_([^_]+(?:_[^_]+)?)$/;
function messageIdInChat(messageId, chat) {
    const parts = exports.SERIALIZED_MESSAGE_ID.exec(messageId);
    const person = chat.trim();
    if (!parts || !isIndividualWid(parts[2]) || !isIndividualWid(person)) {
        return messageId;
    }
    const renamed = `${parts[1]}_${person}_${parts[3]}`;
    return exports.SERIALIZED_MESSAGE_ID.test(renamed) ? renamed : messageId;
}
const PERSON_WID = /^\d{5,}(?::\d+)?@(?:c\.us|s\.whatsapp\.net|lid|hosted|hosted\.lid)$/;
function authorOfMessageId(messageId) {
    const parts = exports.SERIALIZED_MESSAGE_ID.exec(messageId);
    const fourth = parts?.[3].split('_')[1];
    return parts && fourth && chatKind(parts[2]) === 'group' && PERSON_WID.test(fourth) ? fourth : undefined;
}
function messageIdByAuthor(messageId, author) {
    const parts = exports.SERIALIZED_MESSAGE_ID.exec(messageId);
    if (!parts || !authorOfMessageId(messageId) || !PERSON_WID.test(author)) {
        return messageId;
    }
    return `${parts[1]}_${parts[2]}_${parts[3].split('_')[0]}_${author}`;
}
const chatsOfPages = new WeakMap();
function rememberChatOfPage(page, chat) {
    chatsOfPages.set(page, chat);
}
function chatOfPage(page) {
    return chatsOfPages.get(page);
}
//# sourceMappingURL=wa-id.js.map