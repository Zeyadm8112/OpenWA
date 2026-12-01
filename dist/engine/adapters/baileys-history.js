"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BaileysHistory = void 0;
exports.toUnixSeconds = toUnixSeconds;
const wa_id_1 = require("../identity/wa-id");
const baileys_message_mapper_1 = require("./baileys-message-mapper");
const baileys_query_deadline_1 = require("./baileys-query-deadline");
const inbound_media_cap_1 = require("./inbound-media-cap");
function toUnixSeconds(ts) {
    const now = () => Math.floor(Date.now() / 1000);
    if (ts == null) {
        return now();
    }
    if (typeof ts === 'number') {
        return Number.isFinite(ts) ? ts : now();
    }
    if (typeof ts === 'string') {
        const parsed = Number(ts);
        return Number.isFinite(parsed) ? parsed : now();
    }
    const converted = ts.toNumber();
    return Number.isFinite(converted) ? converted : now();
}
function revokeFallbackKey(target, envelope, isSelf) {
    const remoteJid = target.remoteJid ?? envelope.remoteJid;
    const kind = (0, wa_id_1.parseWaId)(envelope.remoteJid ?? '').kind;
    if (envelope.fromMe !== true && kind === 'group') {
        if (target.fromMe === true) {
            const { participant, participantAlt } = envelope;
            return { remoteJid, fromMe: false, participant, participantAlt, id: target.id };
        }
        if (isSelf(target.participant) || isSelf(target.participantAlt))
            return { remoteJid, fromMe: true, id: target.id };
    }
    if (envelope.fromMe === true || target.fromMe !== true)
        return { ...target, remoteJid };
    if (kind !== 'user' && kind !== 'lid')
        return { id: target.id };
    return { remoteJid: envelope.remoteJid, remoteJidAlt: envelope.remoteJidAlt, fromMe: false, id: target.id };
}
class BaileysHistory {
    host;
    static TRACKED_LID_MESSAGES_LIMIT = 2_000;
    lidByMessageId = new Map();
    constructor(host) {
        this.host = host;
    }
    rememberLidMessage(id, chatId, fromMe) {
        this.lidByMessageId.delete(id);
        this.lidByMessageId.set(id, { chatId, fromMe });
        if (this.lidByMessageId.size > BaileysHistory.TRACKED_LID_MESSAGES_LIMIT) {
            const [oldest] = this.lidByMessageId.keys();
            if (oldest !== undefined)
                this.lidByMessageId.delete(oldest);
        }
    }
    addressbookRestored = false;
    sock() {
        return this.host.getSocket();
    }
    async captureHistoryMessages(messages) {
        if (!messages.length) {
            return;
        }
        const generation = this.host.getStoredWriteGeneration?.();
        const current = () => generation === this.host.getStoredWriteGeneration?.();
        const b = await this.host.loadLib();
        if (!current())
            return;
        const nameUpdates = [];
        const mapped = [];
        const revokes = [];
        const sources = new Map();
        const targets = new Map();
        for (const msg of messages) {
            if (msg.key?.id)
                targets.set(msg.key.id, [...(targets.get(msg.key.id) ?? []), msg]);
            if (msg.key?.fromMe !== true && msg.pushName) {
                const sender = (0, baileys_message_mapper_1.keyParticipant)(msg.key ?? {}) ?? msg.key?.remoteJid;
                if (sender) {
                    nameUpdates.push({ id: sender, notify: msg.pushName });
                }
            }
            const incoming = this.mapHistoryMessage(b, msg);
            if (incoming) {
                mapped.push(incoming);
                sources.set(incoming, msg);
            }
            else if (msg.key?.remoteJid) {
                const content = b.normalizeMessageContent(msg.message) ?? msg.message;
                const protocol = content?.protocolMessage;
                if (protocol && protocol.type === b.proto.Message.ProtocolMessage.Type.REVOKE && protocol.key?.id) {
                    revokes.push({ message: msg, target: protocol.key });
                }
            }
        }
        const crossFormRevokes = [];
        const self = this.host.toNeutralJid(this.host.normalizedSelfJid());
        const isSelf = (jid) => !!jid && !!self && this.host.toNeutralJid(jid) === self;
        for (const { message, target } of revokes) {
            const sameId = targets.get(target.id) ?? [];
            const chat = this.host.toNeutralJid(message.key.remoteJid);
            const original = sameId.find(msg => !!msg.key.remoteJid && this.host.toNeutralJid(msg.key.remoteJid) === chat) ?? sameId.at(-1);
            const key = await this.host.applyHistoryRevoke(original?.key ?? revokeFallbackKey(target, message.key, isSelf), message.key);
            if (!current())
                return;
            if (!key?.remoteJid)
                continue;
            const timestamp = toUnixSeconds(original?.messageTimestamp ?? message.messageTimestamp);
            const cleared = this.revokedMessage(key, timestamp);
            mapped.push(cleared);
            const confirmedKey = JSON.stringify([cleared.id, cleared.chatId, cleared.fromMe]);
            for (const remoteJid of [key.remoteJid, message.key.remoteJid]) {
                if (!remoteJid)
                    continue;
                const extra = this.revokedMessage({ ...key, remoteJid }, timestamp);
                if (extra.chatId !== cleared.chatId)
                    crossFormRevokes.push({ confirmedKey, extra });
            }
        }
        if (nameUpdates.length) {
            this.host.upsertContacts(nameUpdates);
        }
        if (mapped.length) {
            const storedRevokes = await this.host.getOnHistoryMessages()?.(mapped);
            if (!current())
                return;
            const baseRevoked = (storedRevokes ?? mapped).filter(m => m.type === 'revoked');
            const confirmedKeys = new Set(baseRevoked.map(m => JSON.stringify([m.id, m.chatId, m.fromMe])));
            const revoked = [];
            const revokedKeys = new Set();
            for (const m of [
                ...baseRevoked,
                ...crossFormRevokes.filter(r => confirmedKeys.has(r.confirmedKey)).map(r => r.extra),
            ]) {
                const revokeKey = JSON.stringify([m.id, m.chatId, m.fromMe]);
                if (revokedKeys.has(revokeKey))
                    continue;
                revokedKeys.add(revokeKey);
                revoked.push(m);
            }
            for (const incoming of mapped) {
                if (incoming.type === 'revoked')
                    continue;
                const original = sources.get(incoming);
                const deleted = revokedKeys.has(JSON.stringify([incoming.id, incoming.chatId, incoming.fromMe]));
                if ((0, wa_id_1.parseWaId)(incoming.chatId).kind === 'lid') {
                    this.rememberLidMessage(incoming.id, incoming.chatId, incoming.fromMe);
                }
                this.host.recordMessage(original, deleted ? 'revoked' : incoming.type, 0, (0, inbound_media_cap_1.isDroppedEphemeral)(incoming));
            }
            for (const m of revoked) {
                const kind = (0, wa_id_1.parseWaId)(m.chatId).kind;
                if (kind === 'lid') {
                    this.host.recordMessageEdit(m.chatId, m.id, '', 'revoked');
                    const phone = await this.host.findPersistedLidPhone?.(m.chatId).catch(() => null);
                    if (!current())
                        return;
                    if (phone)
                        this.host.recordMessageEdit(`${phone}@s.whatsapp.net`, m.id, '', 'revoked');
                }
                else if (kind === 'user') {
                    const tracked = this.lidByMessageId.get(m.id);
                    const candidateLids = new Set([
                        ...(tracked && tracked.fromMe === m.fromMe ? [tracked.chatId] : []),
                        ...(this.host.chatTwins?.(m.chatId) ?? []).filter(jid => (0, wa_id_1.parseWaId)(jid).kind === 'lid'),
                    ]);
                    this.host.recordMessageEdit(m.chatId, m.id, '', 'revoked', key => {
                        if (key.remoteJid && (0, wa_id_1.parseWaId)(key.remoteJid).kind === 'lid') {
                            if ((key.fromMe === true) === m.fromMe)
                                candidateLids.add(key.remoteJid);
                            return false;
                        }
                        return true;
                    });
                    for (const lidChatId of candidateLids) {
                        const phone = await this.host.findPersistedLidPhone?.(lidChatId).catch(() => null);
                        if (!current())
                            return;
                        if (phone && `${phone}@c.us` === this.host.toNeutralJid(m.chatId)) {
                            this.host.recordMessageEdit(lidChatId, m.id, '', 'revoked', key => (key.fromMe === true) === m.fromMe);
                        }
                    }
                }
                else {
                    this.host.recordMessageEdit(m.chatId, m.id, '', 'revoked');
                }
            }
        }
    }
    revokedMessage(key, timestamp) {
        const message = (0, baileys_message_mapper_1.buildIncomingMessageFromBaileys)({
            id: key.id,
            remoteJid: key.remoteJid,
            fromMe: key.fromMe === true,
            participant: (0, baileys_message_mapper_1.keyParticipant)(key),
            body: '',
            contentType: undefined,
            timestamp,
            selfJid: this.host.normalizedSelfJid(),
        }, jid => this.host.toNeutralJid(jid));
        return { ...message, type: 'revoked' };
    }
    async hydrateNames() {
        try {
            const groups = await (0, baileys_query_deadline_1.withQueryDeadline)(this.sock().groupFetchAllParticipating(), baileys_query_deadline_1.BAILEYS_QUERY_BUDGET_MS, 'WhatsApp did not answer the group list query in time');
            const named = Object.values(groups)
                .filter(g => g?.id && g.subject)
                .map(g => ({ id: g.id, name: g.subject }));
            if (named.length) {
                this.host.upsertChats(named);
                this.host.logger.debug('Hydrated group names', { action: 'baileys_hydrate_groups', count: named.length });
            }
        }
        catch (err) {
            this.host.logger.warn('Group name hydration failed', { error: err instanceof Error ? err.message : String(err) });
        }
        try {
            const b = await this.host.loadLib();
            const collections = b.ALL_WA_PATCH_NAMES;
            if (!collections?.length) {
                return;
            }
            const alreadySynced = (this.sock().authState?.creds?.accountSyncCounter ?? 0) > 0;
            if (alreadySynced && !this.addressbookRestored) {
                this.addressbookRestored = true;
                try {
                    await this.restoreAddressbookSnapshot();
                }
                catch (err) {
                    this.addressbookRestored = false;
                    throw err;
                }
            }
            await this.sock().resyncAppState(collections, false);
            this.host.logger.debug('Re-synced app state for contact names', { action: 'baileys_resync_appstate' });
        }
        catch (err) {
            this.host.logger.warn('App-state resync for contact names failed', {
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    static ADDRESSBOOK_COLLECTION = 'critical_unblock_low';
    async restoreAddressbookSnapshot() {
        const name = BaileysHistory.ADDRESSBOOK_COLLECTION;
        await this.sock().authState.keys.set({ 'app-state-sync-version': { [name]: null } });
        await this.sock().resyncAppState([name], true);
        this.host.logger.debug('Restored address-book snapshot', {
            action: 'baileys_restore_addressbook',
            contacts: this.host.contactCount(),
        });
    }
    mapHistoryMessage(b, msg) {
        const raw = msg.message;
        if (!raw || !msg.key?.remoteJid || !msg.key.id) {
            return null;
        }
        const content = b.normalizeMessageContent(raw) ?? raw;
        const contentType = (0, baileys_message_mapper_1.contentTypeOf)(content, b.getContentType);
        if (!contentType ||
            contentType === 'protocolMessage' ||
            contentType === 'reactionMessage' ||
            baileys_message_mapper_1.BAILEYS_NON_CONTENT_TYPES.has(contentType)) {
            return null;
        }
        const body = (0, baileys_message_mapper_1.extractBaileysBody)(content);
        const context = (0, baileys_message_mapper_1.extractBaileysContext)(content);
        const commerce = (0, baileys_message_mapper_1.extractBaileysCommerce)(content, contentType);
        const button = (0, baileys_message_mapper_1.extractBaileysButtonReply)(content, contentType);
        const buttons = (0, baileys_message_mapper_1.extractBaileysButtons)(content, contentType);
        return (0, baileys_message_mapper_1.buildIncomingMessageFromBaileys)({
            id: msg.key.id,
            remoteJid: msg.key.remoteJid,
            fromMe: msg.key.fromMe === true,
            participant: (0, baileys_message_mapper_1.keyParticipant)(msg.key),
            body,
            contentType,
            isPtt: content.audioMessage?.ptt === true,
            timestamp: toUnixSeconds(msg.messageTimestamp),
            pushName: msg.pushName ?? undefined,
            selfJid: this.host.normalizedSelfJid(),
            order: commerce.order,
            product: commerce.product,
            poll: (0, baileys_message_mapper_1.extractBaileysPoll)(content),
            button,
            buttons,
            quotedMessage: context.quotedMessage,
            mentionedJids: context.mentionedJids,
            isCatalogShare: (0, baileys_message_mapper_1.isBaileysCatalogShare)(content),
            album: (0, baileys_message_mapper_1.extractBaileysAlbum)(raw),
            hdCopyOf: (0, baileys_message_mapper_1.extractBaileysHdCopy)(raw),
            ephemeralDuration: this.host.extractEphemeralDuration(msg),
        }, jid => this.host.toNeutralJid(jid));
    }
}
exports.BaileysHistory = BaileysHistory;
//# sourceMappingURL=baileys-history.js.map