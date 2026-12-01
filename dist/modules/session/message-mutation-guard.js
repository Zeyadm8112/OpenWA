"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.phoneKey = phoneKey;
exports.phoneSpellings = phoneSpellings;
exports.storedSpellings = storedSpellings;
exports.provablyDifferent = provablyDifferent;
exports.mutationTargetsForeignRow = mutationTargetsForeignRow;
exports.mutationTargetsForeignRowPersisted = mutationTargetsForeignRowPersisted;
exports.receiptTargetsForeignRow = receiptTargetsForeignRow;
exports.receiptTargetsForeignRowPersisted = receiptTargetsForeignRowPersisted;
const message_entity_1 = require("../message/entities/message.entity");
const wa_id_1 = require("../../engine/identity/wa-id");
const jid_candidates_1 = require("../../engine/identity/jid-candidates");
const judged = (row) => row.engineRef ?? row;
const judgedRefs = (row) => row.engineRef ? (row.engineRef.addressed ? [row.engineRef, row] : [row.engineRef]) : [row];
function phoneKey(local) {
    return local
        .replace(/\D/g, '')
        .replace(/^55(\d{2})9(\d{8})$/, '55$1$2')
        .replace(/^521(\d{10})$/, '52$1')
        .replace(/^549(\d+)$/, '54$1');
}
function phoneSpellings(local) {
    const digits = local.replace(/\D/g, '');
    const key = phoneKey(digits);
    const marked = key
        .replace(/^55(\d{2})(\d{8})$/, (_match, area, line) => `55${area}9${line}`)
        .replace(/^52(\d{10})$/, '521$1')
        .replace(/^54(\d+)$/, '549$1');
    return [...new Set([digits, key, marked])].filter(spelling => spelling !== '' && phoneKey(spelling) === key);
}
async function storedSpellings(jid, directory) {
    const lid = (0, wa_id_1.parseWaId)(jid).kind === 'lid';
    const ids = new Set([jid, ...(await (0, jid_candidates_1.resolveJidCandidates)(jid, directory))]);
    for (const id of [...ids]) {
        const parsed = (0, wa_id_1.parseWaId)(id);
        if (parsed.kind !== 'user')
            continue;
        for (const spelling of phoneSpellings(parsed.userPart)) {
            for (const other of await (0, jid_candidates_1.resolveJidCandidates)(`${spelling}@c.us`, lid ? undefined : directory))
                ids.add(other);
        }
    }
    for (const id of [...ids]) {
        const parsed = (0, wa_id_1.parseWaId)(id);
        if (parsed.kind === 'user')
            ids.add(`${parsed.userPart}@hosted`);
        if (parsed.kind === 'lid')
            ids.add(`${parsed.userPart}@hosted.lid`);
    }
    return [...ids];
}
function entityOf(jid) {
    const parsed = (0, wa_id_1.parseWaId)(jid);
    if (parsed.kind === 'user')
        return { kind: 'user', id: phoneKey(parsed.userPart) };
    if (parsed.kind !== 'unknown')
        return { kind: parsed.kind, id: parsed.userPart };
    return !jid.includes('@') && /^\+?\d[\d -]*$/.test(jid.trim()) ? { kind: 'user', id: phoneKey(jid) } : null;
}
const isPerson = (kind) => kind === 'user' || kind === 'lid';
function isOwnBroadcast(row) {
    const kind = entityOf(row.chatId)?.kind;
    return row.direction === message_entity_1.MessageDirection.OUTGOING && (kind === 'broadcast' || kind === 'status');
}
function receivedThroughList(row, chatId, resolveLid) {
    return (row.direction === message_entity_1.MessageDirection.INCOMING &&
        entityOf(row.chatId)?.kind === 'broadcast' &&
        !provablyDifferent(row.author, chatId, resolveLid));
}
function provablyDifferent(a, b, resolveLid) {
    if (!a || !b || a === b)
        return false;
    const left = entityOf(a);
    const right = entityOf(b);
    if (!left || !right)
        return false;
    if (left.kind === right.kind)
        return left.id !== right.id;
    if (!isPerson(left.kind) || !isPerson(right.kind))
        return true;
    const lid = left.kind === 'lid' ? a : b;
    const phone = left.kind === 'user' ? left.id : right.id;
    const mapped = resolveLid?.(lid);
    return !mapped || phoneKey(mapped) !== phone;
}
function mutationTargetsForeignRow(row, source, resolveLid) {
    const reason = foreignReason(judged(row), source, resolveLid);
    if (!reason || (row.engineRef && !row.engineRef.addressed))
        return reason;
    if (row.engineRef && !foreignReason(row, source, resolveLid))
        return null;
    if (source.callerChatId && !foreignReason(row, { ...source, chatId: source.callerChatId }, resolveLid))
        return null;
    if (!row.engineRef && source.filedAs && !foreignReason(row, { ...source, ...source.filedAs }, resolveLid)) {
        return null;
    }
    return reason;
}
function foreignReason(row, source, resolveLid) {
    const listed = (source.kind === 'reaction' && isOwnBroadcast(row)) || receivedThroughList(row, source.chatId, resolveLid);
    if (!listed && provablyDifferent(row.chatId, source.chatId, resolveLid))
        return 'chat';
    const group = source.chatId.endsWith('@g.us') || row.chatId.endsWith('@g.us');
    const authorOnly = source.kind === 'edit' || (source.kind === 'revoke' && !group);
    if (authorOnly && source.fromMe !== undefined) {
        const expected = source.fromMe ? message_entity_1.MessageDirection.OUTGOING : message_entity_1.MessageDirection.INCOMING;
        if (row.direction && row.direction !== expected)
            return 'direction';
    }
    if (source.kind === 'edit' &&
        group &&
        source.fromMe === false &&
        provablyDifferent(row.author, source.author, resolveLid)) {
        return 'author';
    }
    if (source.kind === 'revoke' &&
        group &&
        source.fromMe === false &&
        source.admin === false &&
        (row.direction === message_entity_1.MessageDirection.OUTGOING || differentWhenPaired(row.author, source.author, resolveLid))) {
        return 'author';
    }
    return null;
}
async function mutationTargetsForeignRowPersisted(row, source, resolveLid) {
    if (!resolveLid)
        return mutationTargetsForeignRow(row, source);
    const phones = new Map();
    await Promise.all([
        ...new Set([
            ...judgedRefs(row).flatMap(ref => [ref.chatId, ref.author]),
            source.chatId,
            source.callerChatId,
            source.author,
            source.filedAs?.chatId,
            source.filedAs?.author,
        ]),
    ].map(async (jid) => {
        if (jid && (0, wa_id_1.parseWaId)(jid).kind === 'lid')
            phones.set(jid, await resolveLid(jid).catch(() => null));
    }));
    return mutationTargetsForeignRow(row, source, jid => phones.get(jid) ?? null);
}
function receiptTargetsForeignRow(row, chatId, resolveLid) {
    return judgedRefs(row).every(ref => !isOwnBroadcast(ref) &&
        !receivedThroughList(ref, chatId, resolveLid) &&
        differentWhenPaired(ref.chatId, chatId, resolveLid));
}
function differentWhenPaired(a, b, resolveLid) {
    const left = a ? entityOf(a) : null;
    const right = b ? entityOf(b) : null;
    if (left && right && left.kind !== right.kind && isPerson(left.kind) && isPerson(right.kind)) {
        if (!resolveLid?.(left.kind === 'lid' ? a : b))
            return false;
    }
    return provablyDifferent(a, b, resolveLid);
}
async function receiptTargetsForeignRowPersisted(row, chatId, resolveLid) {
    if (!resolveLid)
        return receiptTargetsForeignRow(row, chatId);
    const phones = new Map();
    await Promise.all([...new Set([...judgedRefs(row).flatMap(ref => [ref.chatId, ref.author]), chatId])].map(async (jid) => {
        if (jid && (0, wa_id_1.parseWaId)(jid).kind === 'lid')
            phones.set(jid, await resolveLid(jid).catch(() => null));
    }));
    return receiptTargetsForeignRow(row, chatId, jid => phones.get(jid) ?? null);
}
//# sourceMappingURL=message-mutation-guard.js.map