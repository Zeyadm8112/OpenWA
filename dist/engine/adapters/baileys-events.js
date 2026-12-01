"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BaileysEvents = exports.keptInboundRaw = void 0;
exports.differentWaIds = differentWaIds;
exports.keyChatIds = keyChatIds;
exports.isWhatsAppMediaSource = isWhatsAppMediaSource;
exports.revivedInbound = revivedInbound;
const node_crypto_1 = require("node:crypto");
const keyed_mutation_queue_1 = require("../../common/utils/keyed-mutation-queue");
const recovery_queue_1 = require("../../common/utils/recovery-queue");
const baileys_message_mapper_1 = require("./baileys-message-mapper");
const message_mapper_1 = require("./message-mapper");
const baileys_history_1 = require("./baileys-history");
const baileys_secret_payload_1 = require("./baileys-secret-payload");
const engine_not_ready_error_1 = require("../../common/errors/engine-not-ready.error");
const call_not_found_error_1 = require("../../common/errors/call-not-found.error");
const inbound_media_cap_1 = require("./inbound-media-cap");
const baileys_logger_1 = require("./baileys-logger");
const baileys_query_deadline_1 = require("./baileys-query-deadline");
const baileys_group_ack_1 = require("./baileys-group-ack");
const wa_id_1 = require("../identity/wa-id");
const CALL_OUTCOMES = {
    accept: 'accepted',
    reject: 'rejected',
    timeout: 'missed',
};
const PRESENCE_STATES = new Set([
    'available',
    'unavailable',
    'composing',
    'recording',
    'paused',
]);
const RECEIPT_CHAT_KINDS = new Set(['group', 'status']);
const CIPHERTEXT_STUB_TYPE = 2;
function differentWaIds(a, b, toNeutralJid) {
    const x = a.filter((j) => !!j).map(toNeutralJid);
    const y = b.filter((j) => !!j).map(toNeutralJid);
    if (!x.length || !y.length || x.some(j => y.includes(j)))
        return false;
    const lidGap = (p, q) => p.some(j => j.endsWith('@lid')) &&
        !p.some(j => j.endsWith('@c.us')) &&
        !q.some(j => j.endsWith('@lid')) &&
        q.some(j => j.endsWith('@c.us'));
    return !lidGap(x, y) && !lidGap(y, x);
}
function keyChatIds(key) {
    return [key.remoteJid, key.fromMe === true ? undefined : key.remoteJidAlt];
}
function isWhatsAppMediaSource(b, message) {
    const content = b.extractMessageContent(message);
    const type = content ? b.getContentType(content) : undefined;
    const media = type ? content?.[type] : undefined;
    if (!media || typeof media !== 'object')
        return true;
    const node = media;
    const thumbnailOnly = 'thumbnailDirectPath' in media && !('url' in media);
    const url = thumbnailOnly ? undefined : node.url;
    const directPath = thumbnailOnly ? node.thumbnailDirectPath : node.directPath;
    let host = 'mmg.whatsapp.net';
    try {
        if (url)
            host = new URL(url).host;
    }
    catch {
    }
    const target = directPath ? `https://${host}${directPath}` : url;
    if (!target)
        return true;
    try {
        const parsed = new URL(target);
        return (parsed.protocol === 'https:' &&
            parsed.port === '' &&
            (parsed.hostname === 'whatsapp.net' || parsed.hostname.endsWith('.whatsapp.net')));
    }
    catch {
        return false;
    }
}
const MAX_UNANSWERED_REUPLOADS = 5;
function isExpiredMediaAddress(error) {
    const e = error;
    const status = typeof e?.status === 'number' ? e.status : e?.output?.statusCode;
    return status === 404 || status === 410;
}
const BAILEYS_MEDIA_TYPES = new Set([
    'imageMessage',
    'videoMessage',
    'ptvMessage',
    'audioMessage',
    'documentMessage',
    'documentWithCaptionMessage',
    'stickerMessage',
]);
function isBaileysMediaType(contentType) {
    return contentType !== undefined && BAILEYS_MEDIA_TYPES.has(contentType);
}
function mediaSubMessage(normalized) {
    return (normalized.imageMessage ??
        normalized.videoMessage ??
        normalized.ptvMessage ??
        normalized.audioMessage ??
        normalized.documentMessage ??
        normalized.stickerMessage);
}
const keptInboundRaw = (b, msg) => JSON.stringify(msg, b.BufferJSON.replacer);
exports.keptInboundRaw = keptInboundRaw;
function revivedInbound(b, raw) {
    const msg = JSON.parse(raw, b.BufferJSON.reviver);
    if (msg.message)
        msg.message = b.proto.Message.fromObject(msg.message);
    return msg;
}
const sameDelivery = (stored, key) => stored?.remoteJid === key.remoteJid &&
    (0, baileys_message_mapper_1.keyParticipant)(stored ?? {}) === (0, baileys_message_mapper_1.keyParticipant)(key) &&
    (stored?.fromMe === true) === (key.fromMe === true);
class StoreUnreadable extends Error {
    cause;
    constructor(cause) {
        super('The message store could not be read');
        this.cause = cause;
    }
}
class LiveCallMap extends Map {
    clears = 0;
    clear() {
        this.clears++;
        super.clear();
    }
}
class BaileysEvents {
    host;
    unansweredReuploads = new WeakMap();
    static LIVE_CALL_TTL_MS = 2 * 60_000;
    liveCalls = new LiveCallMap();
    rejections = new Map();
    static DELETED_FOR_EVERYONE_LIMIT = 5_000;
    inboundInFlight = new Map();
    deletedForEveryone = new Set();
    decryptedResponses = new Map();
    editedWhileInFlight = new Map();
    outcomesPending = new Map();
    changesAwaitingEmit = new Map();
    changesParked = 0;
    changesAwaiting = 0;
    messageChanges = new keyed_mutation_queue_1.KeyedMutationQueue();
    changesPreparing = 0;
    preparationRoom;
    preparationRetirements = new Set();
    static CHANGES_PARKED_LIMIT = 64;
    copyRemovals = new Map();
    static OUTCOME_HOLD_MS = 5 * 60_000;
    storeGeneration = 0;
    groupAcks = new baileys_group_ack_1.GroupAckAggregator({
        readRoster: groupId => this.readMemberRoster(groupId),
        resolvePhone: jid => this.host.resolvePhone?.(jid) ?? null,
        report: (messageId, status, chatId) => this.host.getOnMessageAck()?.(messageId, status, chatId),
        warn: (message, context) => this.host.logger.warn(message, context),
    });
    constructor(host) {
        this.host = host;
    }
    async readMemberRoster(groupId) {
        const roster = await this.host.readGroupRoster?.(groupId);
        if (!roster)
            return null;
        const isSelf = this.selfMatcher();
        const ownPhone = (0, wa_id_1.userPart)(this.host.normalizedSelfJid());
        const isOwnLid = (jid) => ownPhone !== '' && (0, wa_id_1.parseWaId)(jid).kind === 'lid' && this.host.resolvePhone?.(jid) === ownPhone;
        return roster.filter(forms => !forms.some(jid => isSelf(jid) || isOwnLid(jid)));
    }
    getStoredWriteGeneration() {
        return this.storeGeneration;
    }
    fenceStoredWrites() {
        this.storeGeneration++;
        for (const waiting of this.changesAwaitingEmit.values())
            clearTimeout(waiting.timer);
        this.changesAwaitingEmit.clear();
        this.changesAwaiting = 0;
        const pendingOutcomes = [...this.outcomesPending.values()];
        this.outcomesPending.clear();
        for (const entry of pendingOutcomes) {
            for (const timer of entry.timers)
                clearTimeout(timer);
            entry.timers.clear();
            entry.free();
        }
        const retirements = [...this.preparationRetirements];
        this.preparationRetirements.clear();
        for (const retire of retirements)
            retire();
        this.wakePreparationWaiters();
    }
    wasDeletedForEveryone(messageId) {
        return this.deletedForEveryone.has(messageId);
    }
    pendingEditOf(messageId, target) {
        const edit = this.inboundInFlight.has(messageId) ? this.editedWhileInFlight.get(messageId) : undefined;
        return edit && this.mayChange(target, edit.envelope, false, edit.resolve) ? edit.body : undefined;
    }
    markDeletedForEveryone(messageId) {
        this.deletedForEveryone.add(messageId);
        if (this.deletedForEveryone.size > BaileysEvents.DELETED_FOR_EVERYONE_LIMIT) {
            const [oldest] = this.deletedForEveryone;
            this.deletedForEveryone.delete(oldest);
        }
    }
    async applyHistoryRevoke(target, envelope) {
        if (!target.id)
            return undefined;
        const generation = this.storeGeneration;
        const found = await this.readTarget(target.id, 'checking what a history revoke targets');
        if (generation !== this.storeGeneration)
            return undefined;
        const original = found?.key ?? target;
        const resolve = await this.reportedPhones(original, envelope);
        if (generation !== this.storeGeneration)
            return undefined;
        if (!this.mayChange(original, envelope, true, resolve))
            return undefined;
        if (found)
            this.markDeletedForEveryone(target.id);
        this.changeStoredMessage(this.host.getLoadedLib?.(), target.id, envelope.id, { kind: 'blank', envelope, anyAuthor: true }, resolve);
        return original;
    }
    withOwnStatusDirection(msg) {
        if (msg.key.fromMe === true || msg.key.remoteJid !== 'status@broadcast')
            return msg;
        const isSelf = this.selfMatcher();
        const ownPhone = (0, wa_id_1.userPart)(this.host.normalizedSelfJid());
        const isOwn = (jid) => !!jid &&
            (isSelf(jid) || (ownPhone !== '' && (0, wa_id_1.parseWaId)(jid).kind === 'lid' && this.host.resolvePhone?.(jid) === ownPhone));
        if (![msg.key.participant, msg.key.participantAlt, msg.key.remoteJidAlt].some(isOwn))
            return msg;
        return { ...msg, key: { ...msg.key, fromMe: true } };
    }
    async redeliverInbound(msg) {
        const generation = this.storeGeneration;
        const clears = this.host.accountClears?.();
        const redelivery = {};
        await this.processInboundMessage(msg, { generation, redelivery });
        if (redelivery.unread !== undefined) {
            throw redelivery.unread instanceof Error ? redelivery.unread : new Error('The message store could not be read');
        }
        if (clears !== this.host.accountClears?.())
            return true;
        if (redelivery.held)
            return false;
        return generation === this.storeGeneration || redelivery.announced === true;
    }
    noteUnreadStoredMessage(key) {
        this.unreadKeys.add(key);
    }
    unreadKeys = new WeakSet();
    keepUnread(msg, opts, error, targetId) {
        if (opts.redelivery) {
            opts.redelivery.unread = error;
            return;
        }
        this.host.logger.warn('Keeping a message whose stored target could not be read, to read it once the store answers', {
            msgId: msg.key.id ?? 'unknown',
            targetId: targetId ?? 'unknown',
            error: error instanceof Error ? error.message : String(error),
            action: 'baileys_inbound_kept',
        });
        this.host.keepUnreadInbound?.(msg, targetId);
    }
    keptBehind(msg, targetId, opts, held = false) {
        if (opts.redelivery || !targetId || (!held && this.host.isChangeKept?.(targetId) !== true))
            return false;
        this.host.logger.warn('Keeping a change of a message behind one of it that is kept, to land after it', {
            msgId: msg.key.id ?? 'unknown',
            targetId,
            action: 'baileys_inbound_kept_behind',
        });
        this.host.keepUnreadInbound?.(msg, targetId);
        return true;
    }
    async restoreStoredChange(messageId, change) {
        if (change.kind === 'remove') {
            await this.host.removeStoredMessage(messageId, stored => sameDelivery(stored.key, change.envelope));
            return;
        }
        const stored = await this.host.getStoredMessage(messageId);
        if (!stored)
            return;
        const b = await this.host.loadLib();
        const resolve = await this.reportedPhones(stored.key, change.envelope);
        await this.host.updateStoredMessage(messageId, this.storedChangeOf(b, change, resolve));
    }
    handleMessagesUpsert(event) {
        for (const rawMsg of event.messages) {
            if (!rawMsg.message || !rawMsg.key?.remoteJid) {
                continue;
            }
            const msg = this.withOwnStatusDirection(rawMsg);
            if (msg.userReceipt?.length) {
                this.handleMessageReceiptUpdate(msg.userReceipt.map(receipt => ({ key: msg.key, receipt })));
            }
            const mergedAck = this.mergedAck(msg);
            if (msg.key.fromMe === true && this.host.consumeOwnSend(msg.key.id)) {
                if (mergedAck)
                    this.handleMessagesUpdate([mergedAck]);
                this.host.logger.debug('Skipping the echo of a message this session sent', {
                    msgId: msg.key.id ?? 'unknown',
                    type: event.type,
                });
                continue;
            }
            const firstKey = msg.key.id ? this.inboundInFlight.get(msg.key.id)?.key : undefined;
            if (firstKey && this.namesAnotherMessage(firstKey, msg.key)) {
                this.host.logger.warn('Dropping a message that reuses the id of one still being processed', {
                    msgId: msg.key.id ?? 'unknown',
                    remoteJid: msg.key.remoteJid,
                });
                continue;
            }
            const generation = this.storeGeneration;
            const order = this.host.nextMessageOrder?.();
            const ticket = this.admitInbound(msg);
            const processed = this.host.inboundLimiter
                .run(yieldSlot => this.processInboundMessage(msg, { generation, order, ticket, yieldSlot }))
                .catch((error) => {
                if (generation !== this.storeGeneration)
                    return;
                const closed = error instanceof Error && error.message.startsWith('ConcurrencyLimiter closed');
                this.host.logger.warn(closed
                    ? 'Inbound media limiter closed during teardown; emitting message without media'
                    : 'Inbound media download failed; emitting message without media', { msgId: msg.key?.id ?? 'unknown', ...(closed ? {} : { error: String(error) }) });
                return this.processInboundMessage(msg, { generation, order, skipMedia: true, ticket });
            });
            ticket?.holdUntil(processed);
            void processed.finally(() => ticket?.drop());
            if (mergedAck)
                void processed.then(() => this.handleMessagesUpdate([mergedAck]));
            const id = msg.key.id;
            if (id) {
                const tracked = {
                    key: msg.key,
                    message: msg.message,
                    done: Promise.all([this.inboundInFlight.get(id)?.done, processed]).then(() => undefined),
                    timestamp: (0, baileys_history_1.toUnixSeconds)(msg.messageTimestamp),
                    order: order ?? 0,
                };
                this.inboundInFlight.set(id, tracked);
                void tracked.done.finally(() => {
                    if (this.inboundInFlight.get(id) !== tracked)
                        return;
                    this.inboundInFlight.delete(id);
                    this.editedWhileInFlight.delete(id);
                    this.handOverChanges(id);
                });
            }
        }
    }
    receivedInFlight() {
        const b = this.host.getLoadedLib?.();
        const received = [];
        for (const [id, { key, message, timestamp, order }] of this.inboundInFlight) {
            if (key.fromMe === true || !key.remoteJid)
                continue;
            if (b) {
                const content = b.normalizeMessageContent(message ?? undefined) ?? message ?? undefined;
                if (!b.isRealMessage({ key, message }) || (0, baileys_message_mapper_1.isNonContent)(content, b.getContentType))
                    continue;
            }
            received.push({ chatJid: (0, baileys_message_mapper_1.baileysChatJid)(key.remoteJid, key.participant, false), id, timestamp, order });
        }
        return received;
    }
    mergedAck(msg) {
        if (msg.key.fromMe !== true)
            return undefined;
        const status = (0, baileys_message_mapper_1.mapBaileysStatus)(msg.status);
        const reported = status === 'failed' ||
            ((status === 'delivered' || status === 'read') && (0, wa_id_1.chatKind)(msg.key.remoteJid) === 'individual');
        return reported ? { key: msg.key, update: { status: msg.status } } : undefined;
    }
    namesAnotherMessage(first, key) {
        const neutral = (jid) => this.host.toNeutralJid(jid);
        return ((first.fromMe === true) !== (key.fromMe === true) ||
            differentWaIds(keyChatIds(first), keyChatIds(key), neutral) ||
            (key.fromMe !== true &&
                differentWaIds([first.participant, first.participantAlt], [key.participant, key.participantAlt], neutral)));
    }
    admitInbound(msg) {
        const admit = this.host.getAdmitInbound?.();
        if (!admit)
            return undefined;
        return (0, inbound_media_cap_1.admitInboundSafely)(() => {
            this.host.recordKeyLidMappings(msg.key);
            const remoteJid = msg.key.remoteJid;
            const behindChat = (remoteJid.endsWith('@g.us') || remoteJid.endsWith('@broadcast')) && msg.key.participant;
            return admit({
                id: msg.key.id ?? '',
                chatId: this.host.toNeutralJid((0, baileys_message_mapper_1.baileysChatJid)(remoteJid, msg.key.participant, msg.key.fromMe === true)),
                status: remoteJid === 'status@broadcast',
                needsRoom: this.plannedMediaDownload(this.host.getLoadedLib?.(), msg),
                fromMe: msg.key.fromMe === true,
                ...(behindChat ? { author: this.host.toNeutralJid(msg.key.participant) } : {}),
            });
        }, error => this.host.logger.error(`Could not admit inbound message ${msg.key.id ?? 'unknown'}; processing it without room for media`, String(error)));
    }
    dropsAsEphemeral(msg, ephemeralDuration) {
        return (0, inbound_media_cap_1.isDroppedEphemeral)({
            ephemeralDuration,
            fromMe: msg.key.fromMe === true,
            isStatusBroadcast: msg.key.remoteJid === 'status@broadcast',
        });
    }
    plannedMediaDownload(b, msg) {
        if (!b)
            return true;
        const ownStatusPost = msg.key.fromMe === true && msg.key.remoteJid === 'status@broadcast';
        const normalized = b.normalizeMessageContent(msg.message ?? undefined) ?? msg.message ?? undefined;
        return (isBaileysMediaType((0, baileys_message_mapper_1.contentTypeOf)(normalized, b.getContentType)) &&
            !ownStatusPost &&
            !this.dropsAsEphemeral(msg, (0, baileys_message_mapper_1.extractBaileysContext)(normalized ?? {}).ephemeralDuration) &&
            (0, inbound_media_cap_1.isMediaDownloadEnabled)() &&
            (0, inbound_media_cap_1.coerceDeclaredSize)(mediaSubMessage(normalized ?? {})?.fileLength) <= (0, inbound_media_cap_1.inboundMediaMaxBytes)());
    }
    logContactEvent(event, records = []) {
        const list = records ?? [];
        this.host.logger.debug('Baileys contacts event', {
            action: 'baileys_contacts',
            event,
            count: list.length,
            withName: list.filter(r => r.name || r.notify || r.verifiedName).length,
            withLid: list.filter(r => r.lid).length,
            sample: list.slice(0, 3).map(r => ({ id: r.id, name: r.name, notify: r.notify, lid: r.lid, jid: r.jid })),
        });
    }
    async recordPreviewChange(chatId, messageId, body, type, generation, envelope, isDelete, resolveStored, storedChatId) {
        if (generation !== this.storeGeneration)
            return;
        const pendingLids = new Set();
        const acceptFor = (targetChatId, resolve) => {
            const baseAccept = this.previewAuthor(envelope, isDelete, resolve);
            const targetNeutral = this.host.toNeutralJid(targetChatId);
            const targetKind = (0, wa_id_1.parseWaId)(targetChatId).kind;
            return key => {
                if (targetKind === 'user' && key.remoteJid && (0, wa_id_1.parseWaId)(key.remoteJid).kind === 'lid') {
                    const phone = resolve(key.remoteJid);
                    if (!phone) {
                        pendingLids.add(key.remoteJid);
                        return false;
                    }
                    if (`${phone}@c.us` !== targetNeutral)
                        return false;
                }
                return baseAccept(key);
            };
        };
        this.host.recordMessageEdit(chatId, messageId, body, type, acceptFor(chatId, resolveStored));
        if (storedChatId && storedChatId !== chatId) {
            this.host.recordMessageEdit(storedChatId, messageId, body, type, acceptFor(storedChatId, resolveStored));
        }
        if ((0, wa_id_1.parseWaId)(chatId).kind === 'lid') {
            const phone = await this.host.findPersistedLidPhone?.(chatId).catch(() => null);
            if (generation !== this.storeGeneration)
                return;
            if (phone) {
                const phoneChatId = `${phone}@s.whatsapp.net`;
                this.host.recordMessageEdit(phoneChatId, messageId, body, type, acceptFor(phoneChatId, resolveStored));
            }
        }
        else if (pendingLids.size > 0) {
            const targetPhone = (0, wa_id_1.userPart)(this.host.toNeutralJid(chatId));
            for (const lidChatId of pendingLids) {
                const phone = await this.host.findPersistedLidPhone?.(lidChatId).catch(() => null);
                if (generation !== this.storeGeneration)
                    return;
                if (phone && phone === targetPhone) {
                    const resolveWithLid = (jid) => (0, wa_id_1.userPart)(jid) === (0, wa_id_1.userPart)(lidChatId) ? phone : resolveStored(jid);
                    this.host.recordMessageEdit(lidChatId, messageId, body, type, acceptFor(lidChatId, resolveWithLid));
                }
            }
        }
    }
    previewAuthor(envelope, isDelete, resolve) {
        return key => {
            if (isDelete && (0, wa_id_1.parseWaId)(key.remoteJid ?? '').kind === 'group')
                return true;
            if ((key.fromMe === true) !== (envelope.fromMe === true))
                return false;
            if (key.fromMe === true || !key.participant)
                return true;
            const authors = [key.participant, key.participantAlt];
            const senders = [envelope.participant, envelope.participantAlt];
            return !differentWaIds(authors, senders, this.authorNeutral(authors, senders, resolve));
        };
    }
    async processInboundMessage(msg, opts) {
        try {
            const b = await this.host.loadLib();
            if (opts.generation !== this.storeGeneration)
                return;
            const remoteJid = msg.key.remoteJid;
            const chatJid = (0, baileys_message_mapper_1.baileysChatJid)(remoteJid, msg.key.participant, msg.key.fromMe === true);
            if (!opts.ticket)
                this.host.recordKeyLidMappings(msg.key);
            const normalizedRoot = b.normalizeMessageContent(msg.message ?? undefined) ?? msg.message ?? undefined;
            const contentType = (0, baileys_message_mapper_1.contentTypeOf)(normalizedRoot, b.getContentType);
            if (contentType === 'secretEncryptedMessage' || contentType === 'encReactionMessage') {
                const encrypted = contentType === 'secretEncryptedMessage'
                    ? normalizedRoot?.secretEncryptedMessage
                    : normalizedRoot?.encReactionMessage;
                let handled = false;
                await this.prepareMessageChange(encrypted?.targetMessageKey?.id, opts, async (releasePreparation, yieldSlot) => {
                    if (this.keptBehind(msg, encrypted?.targetMessageKey?.id, opts)) {
                        handled = true;
                        return;
                    }
                    const clears = this.host.accountClears?.();
                    const revealed = await this.revealEncryptedModification(b, msg, normalizedRoot, contentType, opts.generation);
                    if (!revealed)
                        return;
                    if ('unread' in revealed) {
                        if (clears !== this.host.accountClears?.())
                            return;
                        handled = true;
                        return this.keepUnread(msg, opts, revealed.unread, encrypted?.targetMessageKey?.id ?? undefined);
                    }
                    if (opts.generation !== this.storeGeneration)
                        return;
                    handled = true;
                    await this.processMessageChange(b, msg, revealed.content, revealed.contentType, {
                        ...opts,
                        yieldSlot,
                        releasePreparation,
                    });
                });
                if (handled)
                    return;
            }
            if (contentType === 'protocolMessage' || contentType === 'reactionMessage') {
                const targetId = normalizedRoot?.protocolMessage?.key?.id ?? normalizedRoot?.reactionMessage?.key?.id;
                const overwrites = contentType === 'reactionMessage' ||
                    normalizedRoot?.protocolMessage?.type === b.proto.Message.ProtocolMessage.Type.MESSAGE_EDIT;
                await this.prepareMessageChange(targetId, opts, async (releasePreparation, yieldSlot) => {
                    if (overwrites && this.keptBehind(msg, targetId, opts))
                        return;
                    await this.processMessageChange(b, msg, normalizedRoot, contentType, {
                        ...opts,
                        yieldSlot,
                        releasePreparation,
                    });
                });
                return;
            }
            if (contentType && baileys_message_mapper_1.BAILEYS_NON_CONTENT_TYPES.has(contentType)) {
                if (contentType === 'pollUpdateMessage') {
                    const pollId = normalizedRoot?.pollUpdateMessage?.pollCreationMessageKey?.id;
                    await this.prepareMessageChange(pollId, opts, async () => {
                        if (this.keptBehind(msg, pollId, opts))
                            return;
                        await this.processPollVote(b, msg, remoteJid, chatJid, normalizedRoot, opts.generation, opts);
                    });
                }
                if (contentType === 'encEventResponseMessage') {
                    const eventKey = normalizedRoot?.encEventResponseMessage?.eventCreationMessageKey;
                    if (opts.redelivery)
                        await this.readKeptEventResponse(b, msg, normalizedRoot, opts);
                    else if (eventKey && this.unreadKeys.has(eventKey)) {
                        this.keepUnread(msg, opts, new Error('The event an RSVP answers could not be read from the store'), eventKey.id ?? undefined);
                    }
                    else {
                        const decrypted = msg.key.id ? this.decryptedResponses.get(msg.key.id) : undefined;
                        if (msg.key.id)
                            this.decryptedResponses.delete(msg.key.id);
                        if (decrypted !== 'announced')
                            this.keptBehind(msg, eventKey?.id, opts, decrypted === 'held');
                    }
                }
                this.host.logger.debug('Dropping a message that carries no content of its own', {
                    action: 'baileys_drop_non_content',
                    msgId: msg.key.id,
                    remoteJid,
                    contentType,
                });
                return;
            }
            const ciphertextStub = msg.messageStubType === CIPHERTEXT_STUB_TYPE;
            if ((0, baileys_message_mapper_1.isNoiseOnly)(normalizedRoot, ciphertextStub)) {
                this.host.logger.debug('Dropping contentless protocol message', {
                    action: 'baileys_drop_protocol_noise',
                    msgId: msg.key.id,
                    remoteJid,
                    keys: Object.keys(normalizedRoot ?? {}),
                    ...(ciphertextStub ? { ciphertextStub: true } : {}),
                });
                return;
            }
            msg = (0, baileys_message_mapper_1.withoutFastRatchetDistribution)(msg);
            const storedId = msg.key.id ?? null;
            if (storedId !== null && (await this.readStoredMessage(storedId, 'checking for a repeat delivery'))) {
                this.host.logger.debug('Skipping a re-delivered message this session already recorded', {
                    msgId: storedId,
                });
                return;
            }
            if (opts.generation !== this.storeGeneration)
                return;
            const ownStatusPost = msg.key.fromMe === true && remoteJid === 'status@broadcast';
            const incoming = await this.mapMessage(msg, contentType, {
                skipMediaDownload: opts.skipMedia || ownStatusPost,
                ticket: opts.ticket,
                yieldSlot: opts.yieldSlot,
            });
            if (opts.generation !== this.storeGeneration)
                return;
            const deleted = storedId !== null && this.deletedForEveryone.has(storedId);
            const edit = storedId !== null && !deleted ? this.editedWhileInFlight.get(storedId) : undefined;
            const editedBody = edit && this.mayChange(msg.key, edit.envelope, false, edit.resolve) ? edit.body : undefined;
            let toStore = deleted ? { ...msg, message: null } : msg;
            if (editedBody !== undefined) {
                toStore = JSON.parse(JSON.stringify(msg, b.BufferJSON.replacer), b.BufferJSON.reviver);
                const content = b.normalizeMessageContent(toStore.message ?? undefined);
                if (content)
                    (0, baileys_message_mapper_1.setBaileysText)(content, editedBody);
                if (editedBody !== incoming.body || edit?.afterOtherText)
                    incoming.originalBody = incoming.body;
                incoming.body = editedBody;
            }
            const dropped = (0, inbound_media_cap_1.isDroppedEphemeral)(incoming);
            if (opts.generation === this.storeGeneration && !dropped) {
                void this.host.putStoredMessage(toStore)?.catch(err => this.host.logger.warn('Failed to persist message to store', {
                    error: err instanceof Error ? err.message : String(err),
                }));
            }
            if (!deleted || opts.ticket?.revoked) {
                const emit = msg.key.fromMe === true ? this.host.getOnMessageCreate() : this.host.getOnMessage();
                const receipt = opts.ticket ? emit?.(incoming, opts.ticket) : emit?.(incoming);
                this.watchOutcome(msg.key, receipt, opts.generation);
            }
            this.host.recordMessage(msg, deleted ? 'revoked' : incoming.type, opts.order, dropped);
            if (deleted) {
                this.host.recordMessageEdit(chatJid, storedId, '', 'revoked');
            }
            else if (editedBody !== undefined && storedId !== null) {
                this.host.recordMessageEdit(chatJid, storedId, editedBody);
            }
        }
        catch (err) {
            this.host.logger.error(`Unhandled error processing inbound message (id=${msg.key?.id ?? 'unknown'}); dropping`, err instanceof Error ? err.message : String(err));
        }
        finally {
            this.handOverChanges(msg.key?.id);
        }
    }
    async prepareMessageChange(messageId, opts, work) {
        if (opts.generation !== this.storeGeneration)
            return;
        if (!messageId) {
            if (opts.generation === this.storeGeneration)
                await work(() => undefined, opts.yieldSlot);
            return;
        }
        opts.ticket?.drop();
        const run = async () => {
            if (opts.generation !== this.storeGeneration)
                return;
            while (this.changesPreparing >= BaileysEvents.CHANGES_PARKED_LIMIT) {
                if (!this.preparationRoom) {
                    let release;
                    const ready = new Promise(resolve => {
                        release = resolve;
                    });
                    this.preparationRoom = { ready, release };
                }
                await this.preparationRoom.ready;
                if (opts.generation !== this.storeGeneration)
                    return;
            }
            this.changesPreparing++;
            let retired = false;
            let finish;
            let fail;
            const done = new Promise((resolve, reject) => {
                finish = resolve;
                fail = reject;
            });
            let releasePreparation;
            const released = new Promise(resolve => {
                releasePreparation = resolve;
            });
            const gatedYieldSlot = opts.yieldSlot
                ? (fn) => {
                    if (retired || opts.generation !== this.storeGeneration)
                        return fn();
                    return opts.yieldSlot(fn);
                }
                : undefined;
            this.messageChanges.enqueue(messageId, async () => {
                const preparing = (async () => {
                    if (!retired && opts.generation === this.storeGeneration) {
                        await work(releasePreparation, gatedYieldSlot);
                    }
                })().then(finish, fail);
                try {
                    await Promise.race([preparing, released]);
                }
                finally {
                    this.changesPreparing--;
                    this.wakePreparationWaiters();
                }
            });
            const retire = () => {
                retired = true;
                releasePreparation();
                finish();
            };
            this.preparationRetirements.add(retire);
            try {
                await done;
            }
            finally {
                retired = true;
                this.preparationRetirements.delete(retire);
            }
        };
        await (opts.yieldSlot ? opts.yieldSlot(run) : run());
    }
    wakePreparationWaiters() {
        const room = this.preparationRoom;
        this.preparationRoom = undefined;
        room?.release();
    }
    async processMessageChange(b, msg, normalizedRoot, contentType, opts) {
        const remoteJid = msg.key.remoteJid;
        const protocolType = normalizedRoot?.protocolMessage?.type;
        const reaction = contentType === 'reactionMessage';
        const revoke = !reaction && protocolType === b.proto.Message.ProtocolMessage.Type.REVOKE;
        const edit = !reaction && protocolType === b.proto.Message.ProtocolMessage.Type.MESSAGE_EDIT;
        const targetId = normalizedRoot?.protocolMessage?.key?.id ?? normalizedRoot?.reactionMessage?.key?.id;
        let parked = false;
        const inbound = {
            ...opts,
            releasePreparation: () => {
                parked = true;
                opts.releasePreparation();
            },
        };
        const group = remoteJid.endsWith('@g.us');
        const verdict = revoke && group && msg.key.fromMe !== true
            ? await this.judgeGroupDelete(remoteJid, targetId, msg.key)
            : undefined;
        const admin = verdict?.admin;
        const own = verdict?.own === true;
        if (opts.generation !== this.storeGeneration)
            return;
        if ((reaction || revoke || edit) &&
            (await this.targetsForeignMessage(targetId, msg.key, edit || (revoke && (!group || (admin === false && !own))), reaction ? 'reaction' : undefined, inbound)))
            return;
        if (opts.generation !== this.storeGeneration)
            return;
        const apply = () => this.applyMessageChange(b, msg, normalizedRoot, contentType, { ...opts, admin, own });
        if (parked)
            await this.prepareMessageChange(targetId, { ...opts, ticket: undefined }, apply);
        else
            await apply();
    }
    async applyMessageChange(b, msg, normalizedRoot, contentType, opts) {
        const remoteJid = msg.key.remoteJid;
        const chatJid = (0, baileys_message_mapper_1.baileysChatJid)(remoteJid, msg.key.participant, msg.key.fromMe === true);
        if (contentType === 'protocolMessage') {
            const pm = normalizedRoot?.protocolMessage;
            if (pm?.type === b.proto.Message.ProtocolMessage.Type.REVOKE) {
                const from = msg.key.fromMe === true ? this.host.normalizedSelfJid() : chatJid;
                const to = msg.key.fromMe === true ? chatJid : this.host.normalizedSelfJid();
                const revoked = {
                    id: pm.key?.id ?? '',
                    revokedId: pm.key?.id ?? undefined,
                    chatId: this.host.toNeutralJid(chatJid),
                    from: this.host.toNeutralJid(from),
                    to: this.host.toNeutralJid(to),
                    type: 'revoked',
                    body: '',
                    timestamp: (0, baileys_history_1.toUnixSeconds)(msg.messageTimestamp),
                };
                const anyAuthor = opts.admin !== false || opts.own === true;
                const previewAny = opts.admin !== false;
                const target = this.inboundInFlight.get(revoked.id);
                if (target && this.mayChange(target.key, msg.key, anyAuthor)) {
                    this.markDeletedForEveryone(revoked.id);
                }
                const storedKey = (await this.readTarget(revoked.id, 'reading a delete target'))?.key ?? target?.key;
                const resolveStored = await this.reportedPhones(storedKey, target?.key, msg.key);
                if (opts.generation !== this.storeGeneration)
                    return;
                const currentTarget = this.inboundInFlight.get(revoked.id) ?? target;
                if (currentTarget && this.mayChange(currentTarget.key, msg.key, anyAuthor, resolveStored)) {
                    this.markDeletedForEveryone(revoked.id);
                }
                const storedChatJid = storedKey?.remoteJid && this.mayChange(storedKey, msg.key, anyAuthor, resolveStored)
                    ? (0, baileys_message_mapper_1.baileysChatJid)(storedKey.remoteJid, storedKey.participant, storedKey.fromMe === true)
                    : undefined;
                await this.recordPreviewChange(chatJid, revoked.id, '', 'revoked', opts.generation, msg.key, previewAny, resolveStored, storedChatJid);
                if (opts.generation !== this.storeGeneration)
                    return;
                this.changeStoredMessage(b, pm.key?.id, msg.key.id, { kind: 'blank', envelope: msg.key, anyAuthor }, resolveStored);
                const sender = remoteJid === 'status@broadcast' ? (0, baileys_message_mapper_1.keyParticipant)(msg.key) : undefined;
                const member = msg.key.fromMe !== true && msg.key.participant && remoteJid.endsWith('@g.us')
                    ? { participant: this.host.toNeutralJid(msg.key.participant), admin: opts.admin }
                    : {};
                this.announceWhenHandedOn(revoked.id, opts.ticket, () => this.host.getOnMessageRevoked()?.(revoked, {
                    fromMe: msg.key.fromMe === true,
                    ...member,
                    ...(sender ? { participant: this.host.toNeutralJid(sender) } : {}),
                }), true);
                return;
            }
            if (pm?.type === b.proto.Message.ProtocolMessage.Type.MESSAGE_EDIT) {
                const normalizedEdited = b.normalizeMessageContent(pm.editedMessage ?? undefined) ?? pm.editedMessage ?? {};
                const editedContentType = b.getContentType(normalizedEdited);
                const editedSubMessage = normalizedEdited.extendedTextMessage ??
                    normalizedEdited.imageMessage ??
                    normalizedEdited.videoMessage ??
                    normalizedEdited.audioMessage ??
                    normalizedEdited.documentMessage ??
                    normalizedEdited.stickerMessage ??
                    normalizedEdited.locationMessage;
                const contextInfo = editedSubMessage?.contextInfo;
                const base = (0, baileys_message_mapper_1.buildIncomingMessageFromBaileys)({
                    id: pm.key?.id ?? '',
                    remoteJid,
                    fromMe: msg.key.fromMe === true,
                    participant: (0, baileys_message_mapper_1.keyParticipant)(msg.key),
                    body: (0, baileys_message_mapper_1.extractBaileysBody)(normalizedEdited),
                    contentType: editedContentType,
                    isPtt: normalizedEdited.audioMessage?.ptt === true,
                    timestamp: this.toEditUnixSeconds(pm.timestampMs, msg.messageTimestamp),
                    selfJid: this.host.normalizedSelfJid(),
                    mentionedJids: contextInfo?.mentionedJid ?? undefined,
                }, jid => this.host.toNeutralJid(jid));
                const hasMedia = editedContentType === 'imageMessage' ||
                    editedContentType === 'videoMessage' ||
                    editedContentType === 'audioMessage' ||
                    editedContentType === 'documentMessage' ||
                    editedContentType === 'documentWithCaptionMessage' ||
                    editedContentType === 'stickerMessage';
                const edited = (0, message_mapper_1.buildEditedMessage)(base, hasMedia);
                const recordInFlightEdit = (resolve) => {
                    const earlier = this.editedWhileInFlight.get(edited.messageId);
                    const afterOtherText = !!earlier && (earlier.afterOtherText || earlier.body !== edited.body);
                    this.editedWhileInFlight.delete(edited.messageId);
                    this.editedWhileInFlight.set(edited.messageId, {
                        envelope: msg.key,
                        body: edited.body,
                        afterOtherText,
                        resolve,
                    });
                    if (this.editedWhileInFlight.size > BaileysEvents.DELETED_FOR_EVERYONE_LIMIT) {
                        const [oldest] = this.editedWhileInFlight.keys();
                        this.editedWhileInFlight.delete(oldest);
                    }
                };
                const target = this.inboundInFlight.get(edited.messageId);
                if (target && this.mayChange(target.key, msg.key, false)) {
                    recordInFlightEdit();
                }
                const storedKey = (await this.readTarget(edited.messageId, 'reading an edit target'))?.key ?? target?.key;
                const resolveStored = await this.reportedPhones(storedKey, target?.key, msg.key);
                if (opts.generation !== this.storeGeneration)
                    return;
                const currentTarget = this.inboundInFlight.get(edited.messageId);
                if (currentTarget && this.mayChange(currentTarget.key, msg.key, false, resolveStored)) {
                    recordInFlightEdit(resolveStored);
                }
                else if (this.editedWhileInFlight.get(edited.messageId)?.envelope === msg.key) {
                    this.editedWhileInFlight.delete(edited.messageId);
                }
                const storedChatJid = storedKey?.remoteJid && this.mayChange(storedKey, msg.key, false, resolveStored)
                    ? (0, baileys_message_mapper_1.baileysChatJid)(storedKey.remoteJid, storedKey.participant, storedKey.fromMe === true)
                    : undefined;
                await this.recordPreviewChange(chatJid, edited.messageId, edited.body, undefined, opts.generation, msg.key, false, resolveStored, storedChatJid);
                if (opts.generation !== this.storeGeneration)
                    return;
                this.changeStoredMessage(b, edited.messageId, msg.key.id, { kind: 'text', envelope: msg.key, anyAuthor: false, body: edited.body }, resolveStored);
                this.announceWhenHandedOn(edited.messageId, opts.ticket, () => {
                    if (opts.redelivery)
                        opts.redelivery.announced = true;
                    this.host.getOnMessageEdited()?.(edited);
                }, false, opts.redelivery);
                return;
            }
            return;
        }
        if (contentType === 'reactionMessage') {
            const rm = normalizedRoot?.reactionMessage;
            if (opts.generation !== this.storeGeneration)
                return;
            const event = {
                messageId: rm?.key?.id ?? '',
                chatId: this.host.toNeutralJid(chatJid),
                reaction: rm?.text ?? '',
                senderId: this.host.toNeutralJid((0, baileys_message_mapper_1.keyParticipant)(msg.key) ?? (msg.key.fromMe === true ? this.host.normalizedSelfJid() : remoteJid)),
            };
            this.announceWhenHandedOn(rm?.key?.id, opts.ticket, () => {
                if (opts.redelivery)
                    opts.redelivery.announced = true;
                this.host.getOnMessageReaction()?.(event);
            }, false, opts.redelivery);
            return;
        }
    }
    announceWhenHandedOn(messageId, ticket, announce, behindChangesOnly = false, redelivery) {
        const waiting = messageId && !ticket ? this.changesAwaitingEmit.get(messageId) : undefined;
        const waits = !!waiting || (!behindChangesOnly && !ticket && !!messageId && this.inboundInFlight.has(messageId));
        if (redelivery && this.host.isReady?.() === false) {
            redelivery.held = true;
            return;
        }
        if (!messageId || !waits || this.changesAwaiting >= BaileysEvents.CHANGES_PARKED_LIMIT) {
            announce();
            return;
        }
        if (redelivery) {
            redelivery.held = true;
            return;
        }
        this.changesAwaiting++;
        if (waiting) {
            waiting.announce.push(announce);
            return;
        }
        const timer = setTimeout(() => this.handOverChanges(messageId), 3 * (0, inbound_media_cap_1.inboundMediaTimeoutMs)());
        timer.unref();
        this.changesAwaitingEmit.set(messageId, { announce: [announce], timer, generation: this.storeGeneration });
    }
    handOverChanges(messageId) {
        const waiting = messageId ? this.changesAwaitingEmit.get(messageId) : undefined;
        if (!messageId || !waiting)
            return;
        this.changesAwaitingEmit.delete(messageId);
        clearTimeout(waiting.timer);
        this.changesAwaiting -= waiting.announce.length;
        if (waiting.generation !== this.storeGeneration)
            return;
        for (const announce of waiting.announce) {
            try {
                announce();
            }
            catch (err) {
                this.host.logger.warn('Failed to announce a change that waited for its message', {
                    msgId: messageId,
                    error: err instanceof Error ? err.message : String(err),
                });
            }
        }
    }
    watchOutcome(key, receipt, generation = this.storeGeneration) {
        const id = key.id;
        if (!id || !receipt?.settled)
            return;
        const release = key.remoteJid === 'status@broadcast' || generation !== this.storeGeneration ? undefined : this.holdOutcome(id);
        void Promise.resolve(receipt.settled)
            .then(result => result?.conflict === true && generation === this.storeGeneration
            ? this.dropConflictingCopy(key, id)
            : undefined)
            .catch((err) => this.host.logger.warn('Could not act on what the session made of a message', {
            msgId: id,
            error: err instanceof Error ? err.message : String(err),
        }))
            .finally(() => release?.());
    }
    holdOutcome(id) {
        let hold = this.outcomesPending.get(id);
        if (!hold) {
            let free;
            const ended = new Promise(resolve => (free = resolve));
            hold = { count: 0, ended, free, timers: new Set() };
            this.outcomesPending.set(id, hold);
        }
        const entry = hold;
        entry.count++;
        let ended = false;
        const end = () => {
            if (ended)
                return;
            ended = true;
            clearTimeout(timer);
            entry.timers.delete(timer);
            if (--entry.count > 0)
                return;
            if (this.outcomesPending.get(id) === entry)
                this.outcomesPending.delete(id);
            entry.free();
        };
        const timer = setTimeout(end, BaileysEvents.OUTCOME_HOLD_MS);
        timer.unref();
        entry.timers.add(timer);
        return end;
    }
    async dropConflictingCopy(key, id) {
        this.host.logger.warn('Dropping the stored copy of a message that reuses the id of another message', {
            msgId: id,
            remoteJid: key.remoteJid,
        });
        try {
            await this.host.removeStoredMessage(id, stored => sameDelivery(stored.key, key));
        }
        catch (err) {
            if ((0, recovery_queue_1.isDatabaseUnavailable)(err) && this.host.keepStoredChange) {
                this.host.logger.warn('Keeping the removal of a conflicting stored copy, to run it once the store answers', {
                    msgId: id,
                    action: 'baileys_copy_change_kept',
                });
                this.host.keepStoredChange(id, `remove:${(0, baileys_message_mapper_1.keyParticipant)(key) ?? key.remoteJid ?? ''}`, {
                    kind: 'remove',
                    envelope: key,
                    anyAuthor: false,
                });
            }
            else {
                this.host.logger.warn('Failed to remove the stored copy of a conflicting message', {
                    msgId: id,
                    error: err instanceof Error ? err.message : String(err),
                });
            }
        }
        const removed = this.removalsOf(id) + 1;
        this.copyRemovals.delete(id);
        this.copyRemovals.set(id, removed);
        if (this.copyRemovals.size > BaileysEvents.DELETED_FOR_EVERYONE_LIMIT) {
            const [oldest] = this.copyRemovals.keys();
            this.copyRemovals.delete(oldest);
        }
    }
    removalsOf(id) {
        return this.copyRemovals.get(id) ?? 0;
    }
    async readTarget(messageId, purpose, strict = false) {
        const processing = this.inboundInFlight.get(messageId);
        let stored;
        try {
            stored = await this.readStoredMessage(messageId, purpose, strict);
        }
        catch (error) {
            if (!(processing ?? this.inboundInFlight.get(messageId)))
                throw error;
            stored = null;
        }
        if (stored)
            return { key: stored.key, message: stored.message };
        const inFlight = processing ?? this.inboundInFlight.get(messageId);
        return inFlight ? { key: inFlight.key, message: inFlight.message, processing: inFlight.done } : null;
    }
    async readStoredMessage(messageId, purpose, strict = false) {
        try {
            const stored = (await this.host.getStoredMessage(messageId)) ?? null;
            if (!stored && strict && this.host.isStoredCopyKept?.(messageId)) {
                throw new StoreUnreadable(new Error('The stored copy of the message is not written yet'));
            }
            return stored;
        }
        catch (err) {
            if (err instanceof StoreUnreadable)
                throw err;
            if (strict)
                throw new StoreUnreadable(err);
            this.host.logger.warn(`Could not read the message store while ${purpose}`, {
                msgId: messageId,
                error: err instanceof Error ? err.message : String(err),
            });
            return null;
        }
    }
    async revealEncryptedModification(b, msg, content, contentType, generation) {
        try {
            const isEdit = contentType === 'secretEncryptedMessage';
            const encrypted = isEdit ? content?.secretEncryptedMessage : content?.encReactionMessage;
            const targetKey = encrypted?.targetMessageKey;
            const targetId = targetKey?.id;
            const payload = (0, baileys_secret_payload_1.bytesOf)(encrypted?.encPayload);
            const iv = (0, baileys_secret_payload_1.bytesOf)(encrypted?.encIv);
            if (!encrypted || !targetKey || !targetId || !payload || !iv)
                return undefined;
            if (isEdit) {
                const type = encrypted.secretEncType;
                const editType = b.proto.Message.SecretEncryptedMessage.SecretEncType.MESSAGE_EDIT;
                if (type !== editType && type !== 'MESSAGE_EDIT')
                    return undefined;
            }
            let original;
            try {
                original = await this.readTarget(targetId, 'reading the message an encrypted edit or reaction targets', true);
            }
            catch (error) {
                if (error instanceof StoreUnreadable)
                    return { unread: error.cause };
                throw error;
            }
            if (generation !== undefined && generation !== this.storeGeneration)
                return undefined;
            const secret = (0, baileys_secret_payload_1.messageSecretOf)(original?.message);
            if (!original || !secret) {
                this.host.logger.debug('Cannot read an encrypted edit or reaction: the message it targets is not stored', {
                    action: 'baileys_encrypted_unreadable',
                    msgId: msg.key.id ?? 'unknown',
                    targetId,
                });
                return undefined;
            }
            const own = this.ownBareJids();
            const plaintext = (0, baileys_secret_payload_1.decryptSecretPayload)({
                kind: isEdit ? 'edit' : 'reaction',
                secret,
                iv,
                payload,
                targetId,
                targetAuthors: this.decryptionSenderForms(original.key, own),
                modifiers: this.decryptionSenderForms(msg.key, own),
            });
            if (!plaintext) {
                this.host.logger.debug('An encrypted edit or reaction did not authenticate against its target', {
                    action: 'baileys_encrypted_unauthentic',
                    msgId: msg.key.id ?? 'unknown',
                    targetId,
                });
                return undefined;
            }
            if (isEdit) {
                const protocolMessage = b.proto.Message.decode(plaintext).protocolMessage;
                if (protocolMessage?.type !== b.proto.Message.ProtocolMessage.Type.MESSAGE_EDIT ||
                    protocolMessage.key?.id !== targetId) {
                    return undefined;
                }
                return { content: { protocolMessage }, contentType: 'protocolMessage' };
            }
            const reaction = b.proto.Message.ReactionMessage.decode(plaintext);
            return {
                content: { reactionMessage: { key: targetKey, text: reaction.text ?? '' } },
                contentType: 'reactionMessage',
            };
        }
        catch (error) {
            this.host.logger.debug('Could not read an encrypted edit or reaction', {
                action: 'baileys_encrypted_failed',
                msgId: msg.key.id ?? 'unknown',
                error: error instanceof Error ? error.message : String(error),
            });
            return undefined;
        }
    }
    async targetsForeignMessage(targetId, key, checkAuthor, kind, inbound) {
        if (!targetId)
            return false;
        let waitedFor;
        let heldUntil;
        let reread = false;
        for (;;) {
            if (inbound?.generation !== undefined && inbound.generation !== this.storeGeneration)
                return true;
            const removals = this.removalsOf(targetId);
            const found = await this.readTarget(targetId, 'checking what an edit, revoke or reaction targets');
            if (inbound?.generation !== undefined && inbound.generation !== this.storeGeneration)
                return true;
            const removedSince = waitedFor !== undefined && this.removalsOf(targetId) !== waitedFor.removals;
            const original = found && !found.processing ? found.key : removedSince ? undefined : (found?.key ?? waitedFor?.key);
            if (!original || !this.readsAsForeign(original, key, checkAuthor, kind))
                return false;
            const processing = found?.processing;
            const hold = this.outcomesPending.get(targetId);
            if (hold) {
                waitedFor ??= { key: original, removals };
                heldUntil ??= Date.now() + BaileysEvents.OUTCOME_HOLD_MS;
                const left = heldUntil - Date.now();
                if (left > 0 && (await this.parkUntil(hold.ended, left, inbound)))
                    continue;
            }
            else if (!waitedFor && processing && original.remoteJid !== 'status@broadcast' && original.fromMe !== true) {
                waitedFor = { key: original, removals };
                if (await this.parkUntil(processing, 3 * (0, inbound_media_cap_1.inboundMediaTimeoutMs)(), inbound))
                    continue;
            }
            if (inbound?.generation !== undefined && inbound.generation !== this.storeGeneration)
                return true;
            if (!reread && this.removalsOf(targetId) !== removals) {
                reread = true;
                continue;
            }
            this.host.logger.warn('Dropping an edit, revoke or reaction aimed at a message from another chat or author', {
                msgId: key.id ?? 'unknown',
                targetId,
                remoteJid: key.remoteJid,
            });
            return true;
        }
    }
    async parkUntil(until, limitMs, inbound) {
        if (inbound?.generation !== undefined && inbound.generation !== this.storeGeneration)
            return false;
        if (this.changesParked >= BaileysEvents.CHANGES_PARKED_LIMIT)
            return false;
        this.changesParked++;
        try {
            inbound?.releasePreparation?.();
            if (!inbound?.releasePreparation)
                inbound?.ticket?.drop();
            const wait = () => new Promise(resolve => {
                let wake = resolve;
                const end = () => {
                    clearTimeout(timer);
                    wake?.();
                    wake = null;
                };
                const timer = setTimeout(end, limitMs);
                timer.unref();
                until.then(end, end);
            });
            await (inbound?.yieldSlot ? inbound.yieldSlot(wait) : wait());
            return true;
        }
        finally {
            this.changesParked--;
        }
    }
    authorNeutral(a, b, resolve) {
        const hasLid = (jids) => jids.some(jid => !!jid && (0, wa_id_1.parseWaId)(jid).kind === 'lid');
        const bridge = resolve && !(hasLid(a) && hasLid(b)) ? resolve : undefined;
        return jid => {
            const phone = bridge && (0, wa_id_1.parseWaId)(jid).kind === 'lid' ? bridge(jid) : null;
            return phone ? `${phone}@c.us` : this.host.toNeutralJid(jid);
        };
    }
    readsAsForeign(original, key, checkAuthor, kind, resolve) {
        const broadcast = kind === 'reaction' && !!original.remoteJid?.endsWith('@broadcast');
        if (broadcast && original.fromMe === true)
            return false;
        const originalChats = keyChatIds(original);
        if (broadcast && original.remoteJid !== 'status@broadcast')
            originalChats.push(original.participant);
        const neutral = (jid) => this.host.toNeutralJid(jid);
        const authors = [original.participant, original.participantAlt];
        const senders = [key.participant, key.participantAlt];
        return (differentWaIds(originalChats, keyChatIds(key), neutral) ||
            (checkAuthor &&
                ((original.fromMe === true) !== (key.fromMe === true) ||
                    (key.fromMe !== true && differentWaIds(authors, senders, this.authorNeutral(authors, senders, resolve))))));
    }
    changeStoredMessage(b, messageId, changeId, change, resolve) {
        if (!messageId)
            return;
        const generation = this.storeGeneration;
        const clears = this.host.accountClears?.();
        const keep = (error) => {
            if (clears !== this.host.accountClears?.())
                return false;
            this.host.logger.warn('Keeping an edit or delete of a stored copy, to apply it once the store answers', {
                msgId: messageId,
                kind: change.kind,
                ...(error instanceof Error ? { error: error.message } : {}),
                action: 'baileys_copy_change_kept',
            });
            this.host.keepStoredChange?.(messageId, changeId || messageId, change);
            return true;
        };
        if (this.host.isStoredCopyKept?.(messageId)) {
            keep();
            return;
        }
        const apply = async () => {
            if (generation !== this.storeGeneration) {
                keep();
                return;
            }
            const changed = this.storedChangeOf(b, change, resolve);
            let fenced = false;
            await this.host.updateStoredMessage(messageId, stored => {
                if (generation === this.storeGeneration)
                    return changed(stored);
                fenced = true;
                return null;
            });
            if (fenced)
                keep();
        };
        const inFlight = this.inboundInFlight.get(messageId)?.done;
        void (inFlight ? inFlight.then(apply) : apply()).catch(err => {
            if ((0, recovery_queue_1.isDatabaseUnavailable)(err) && keep(err))
                return;
            this.host.logger.warn('Failed to apply an edit or delete to the message store', {
                msgId: messageId,
                error: err instanceof Error ? err.message : String(err),
            });
        });
    }
    storedChangeOf(b, change, resolve) {
        return stored => {
            if (!this.mayChange(stored.key, change.envelope, change.anyAuthor, resolve))
                return null;
            if (change.kind === 'blank')
                return { ...stored, message: null };
            const content = b?.normalizeMessageContent(stored.message ?? undefined);
            return content && (0, baileys_message_mapper_1.setBaileysText)(content, change.body ?? '') ? stored : null;
        };
    }
    async reportedPhones(...keys) {
        const lids = new Set(keys
            .flatMap(key => [key?.remoteJid, key?.participant])
            .filter((jid) => !!jid && (0, wa_id_1.parseWaId)(jid).kind === 'lid'));
        const pairs = new Map();
        await Promise.all([...lids].map(async (lid) => {
            const phone = await this.host.findPersistedLidPhone?.(lid).catch(() => null);
            if (phone)
                pairs.set((0, wa_id_1.userPart)(lid), phone);
        }));
        return jid => pairs.get((0, wa_id_1.userPart)(jid)) ?? null;
    }
    mayChange(target, envelope, isDelete, resolve) {
        const neutral = (jids) => jids.filter((jid) => !!jid).map(jid => this.host.toNeutralJid(jid));
        const chat = (key) => neutral([key.remoteJid, key.fromMe ? undefined : key.remoteJidAlt]);
        const author = (key) => key.fromMe === true ? ['fromMe'] : key.participant ? neutral([key.participant, key.participantAlt]) : chat(key);
        const overlap = (a, b) => {
            if ((0, wa_id_1.parseWaId)(a[0] ?? '').kind === 'lid' && (0, wa_id_1.parseWaId)(b[0] ?? '').kind === 'lid' && a[0] !== b[0])
                return false;
            return a.some(left => b.some(right => {
                if (left === right)
                    return true;
                const l = (0, wa_id_1.parseWaId)(left).kind;
                const r = (0, wa_id_1.parseWaId)(right).kind;
                return ((l === 'lid' && r === 'user' && resolve?.(left) === (0, wa_id_1.userPart)(right)) ||
                    (r === 'lid' && l === 'user' && resolve?.(right) === (0, wa_id_1.userPart)(left)));
            }));
        };
        if (!overlap(chat(target), chat(envelope)))
            return false;
        const inGroup = chat(target).some(jid => (0, wa_id_1.parseWaId)(jid).kind === 'group');
        return (isDelete && inGroup) || overlap(author(target), author(envelope));
    }
    async judgeGroupDelete(groupJid, targetId, envelope) {
        if (!targetId)
            return undefined;
        const before = this.inboundInFlight.get(targetId);
        const stored = await this.readStoredMessage(targetId, 'checking whose message a group delete names');
        const after = this.inboundInFlight.get(targetId);
        const copies = [before?.key, stored?.key, after?.key].filter((key) => !!key);
        const resolve = await this.reportedPhones(...copies, envelope);
        const own = copies.length > 0 && copies.every(key => !this.readsAsForeign(key, envelope, true, undefined, resolve));
        const live = [before, after].filter(entry => entry && !(stored && this.namesAnotherMessage(stored.key, entry.key)));
        const held = live.length > 0 || this.outcomesPending.has(targetId);
        if (own && !held)
            return { own };
        try {
            let members;
            if (held)
                members = this.host.peekGroupMembers?.(groupJid);
            else {
                const read = this.host.readGroupMembers?.(groupJid);
                if (!read)
                    return { own };
                members = await (0, baileys_query_deadline_1.withQueryDeadline)(read, baileys_query_deadline_1.BAILEYS_QUERY_BUDGET_MS, 'WhatsApp did not answer the group metadata query in time');
            }
            const neutral = (jid) => this.host.toNeutralJid(jid);
            const sender = [envelope.participant, envelope.participantAlt].filter((jid) => !!jid).map(neutral);
            return { own, admin: members?.find(member => member.ids.some(jid => sender.includes(neutral(jid))))?.admin };
        }
        catch (err) {
            this.host.logger.warn('Could not read the group roster to check a delete; applying it', {
                groupId: groupJid,
                msgId: envelope.id,
                error: err instanceof Error ? err.message : String(err),
            });
            return { own };
        }
    }
    handleMessagesUpdate(updates) {
        for (const u of updates) {
            const status = (0, baileys_message_mapper_1.mapBaileysStatus)(u.update?.status);
            if (status && u.key?.id && u.key.fromMe !== false) {
                const chatId = u.key.remoteJid ? this.host.toNeutralJid(u.key.remoteJid) : undefined;
                this.host.getOnMessageAck()?.(u.key.id, status, chatId);
            }
            const held = !!u.key?.id && this.host.isChangeKept?.(u.key.id) === true;
            for (const rsvp of u.update?.eventResponses ?? []) {
                const responseId = rsvp.eventResponseMessageKey?.id;
                if (responseId) {
                    this.decryptedResponses.set(responseId, held ? 'held' : 'announced');
                    if (this.decryptedResponses.size > BaileysEvents.DELETED_FOR_EVERYONE_LIMIT) {
                        const [oldest] = this.decryptedResponses.keys();
                        this.decryptedResponses.delete(oldest);
                    }
                    if (held)
                        continue;
                }
                void this.emitEventResponse(u.key, rsvp).catch(err => this.host.logger.warn('Failed to report an event response', {
                    msgId: u.key?.id,
                    error: err instanceof Error ? err.message : String(err),
                }));
            }
        }
    }
    handleMessageReceiptUpdate(updates) {
        const onReceipt = this.host.getOnMessageReceipt();
        if (!onReceipt && !this.host.getOnMessageAck()) {
            return;
        }
        const isSelf = this.selfMatcher();
        for (const { key, receipt } of Array.isArray(updates) ? updates : []) {
            if (!key?.id ||
                !key.remoteJid ||
                key.fromMe !== true ||
                !RECEIPT_CHAT_KINDS.has((0, wa_id_1.chatKind)(key.remoteJid)) ||
                !receipt?.userJid ||
                isSelf(receipt.userJid)) {
                continue;
            }
            const stamps = [
                ['delivered', receipt.receiptTimestamp],
                ['read', receipt.readTimestamp],
                ['played', receipt.playedTimestamp],
            ];
            for (const [status, ts] of stamps) {
                if (ts == null)
                    continue;
                const event = {
                    messageId: key.id,
                    chatId: this.host.toNeutralJid(key.remoteJid),
                    participant: this.host.toNeutralJid(receipt.userJid),
                    status,
                    timestamp: (0, baileys_history_1.toUnixSeconds)(ts),
                };
                onReceipt?.(event);
                void this.groupAcks.record(event).catch(error => this.host.logger.warn('Following the acks of a group message failed', {
                    messageId: event.messageId,
                    error: error instanceof Error ? error.message : String(error),
                }));
            }
        }
    }
    selfMatcher() {
        const selfJid = this.host.normalizedSelfJid();
        if (!selfJid) {
            return () => false;
        }
        const phone = (0, wa_id_1.userPart)(selfJid);
        const lid = this.host.getSocketOrNull()?.user?.lid;
        const lidUser = lid ? (0, wa_id_1.userPart)(lid) : undefined;
        return (jid) => {
            if (!jid)
                return false;
            const { kind, userPart: user } = (0, wa_id_1.parseWaId)(jid);
            if (kind === 'user')
                return user === phone;
            return kind === 'lid' && user === lidUser;
        };
    }
    async readKeptEventResponse(b, msg, content, opts) {
        const encrypted = content?.encEventResponseMessage;
        const eventKey = encrypted?.eventCreationMessageKey;
        const encPayload = (0, baileys_secret_payload_1.bytesOf)(encrypted?.encPayload);
        const encIv = (0, baileys_secret_payload_1.bytesOf)(encrypted?.encIv);
        if (!eventKey?.id || !encPayload || !encIv)
            return;
        let stored;
        try {
            stored = await this.readStoredMessage(eventKey.id, 'reading the event an RSVP answers', true);
        }
        catch (error) {
            if (error instanceof StoreUnreadable)
                return this.keepUnread(msg, opts, error.cause, eventKey.id);
            throw error;
        }
        const eventEncKey = (0, baileys_secret_payload_1.messageSecretOf)(stored?.message);
        const socket = this.host.getSocketOrNull();
        const meId = socket?.user?.id;
        if (!stored || !eventEncKey || !meId) {
            this.host.logger.debug('Cannot read a kept RSVP: its event is not stored, or has no secret', {
                action: 'baileys_event_response_unreadable',
                msgId: msg.key.id ?? 'unknown',
                eventId: eventKey.id,
            });
            return;
        }
        try {
            const me = b.jidNormalizedUser(meId);
            const creator = eventKey.participant || eventKey.remoteJid || '';
            const creatorPn = b.isLidUser(creator)
                ? ((await socket?.signalRepository?.lidMapping?.getPNForLID(creator)) ?? creator)
                : creator;
            const eventCreatorJid = b.getKeyAuthor({ remoteJid: b.jidNormalizedUser(creatorPn), fromMe: me === creatorPn }, me);
            const responderJid = b.getKeyAuthor(msg.key, me);
            const response = b.decryptEventResponse({ encPayload, encIv }, { eventEncKey, eventCreatorJid, eventMsgId: eventKey.id, responderJid });
            await this.emitEventResponse(eventKey, { eventResponseMessageKey: msg.key, senderTimestampMs: response.timestampMs, response }, opts);
        }
        catch (error) {
            this.host.logger.debug('Could not read a kept RSVP', {
                action: 'baileys_event_response_failed',
                msgId: msg.key.id ?? 'unknown',
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }
    async emitEventResponse(eventKey, rsvp, redelivered) {
        const callback = this.host.getOnEventResponse();
        const envelope = rsvp.eventResponseMessageKey;
        if (!callback || !eventKey?.id || !eventKey.remoteJid || !envelope?.id)
            return;
        const generation = redelivered?.generation ?? this.storeGeneration;
        this.host.recordKeyLidMappings(envelope);
        const stored = await this.readStoredMessage(eventKey.id, 'reading the event an RSVP answers');
        if (generation !== this.storeGeneration)
            return;
        if (stored && differentWaIds(keyChatIds(stored.key), keyChatIds(envelope), jid => this.host.toNeutralJid(jid))) {
            this.host.logger.warn('Dropping an event response sent in a chat other than its event', {
                msgId: eventKey.id,
                responseMessageId: envelope.id,
                remoteJid: envelope.remoteJid,
            });
            return;
        }
        const fromMe = envelope.fromMe === true;
        const chatJid = envelope.remoteJid ?? eventKey.remoteJid;
        const responder = (0, baileys_message_mapper_1.keyParticipant)(envelope) ?? (fromMe ? this.host.normalizedSelfJid() : chatJid);
        if (!responder)
            return;
        const event = {
            eventMessageId: eventKey.id,
            chatId: this.host.toNeutralJid(chatJid),
            responderId: this.host.toNeutralJid(responder),
            fromMe,
            response: (0, baileys_message_mapper_1.mapBaileysEventResponseType)(rsvp.response?.response),
            responseMessageId: envelope.id,
            timestamp: this.toEditUnixSeconds(rsvp.senderTimestampMs ?? rsvp.response?.timestampMs, Math.floor(Date.now() / 1000)),
        };
        const guests = rsvp.response?.extraGuestCount;
        if (typeof guests === 'number' && Number.isFinite(guests))
            event.extraGuestCount = guests;
        const known = this.host.findContact(responder);
        if (known?.name || known?.pushName) {
            event.contact = {
                ...(known.name ? { name: known.name } : {}),
                ...(known.pushName ? { pushName: known.pushName } : {}),
            };
        }
        if (stored?.message) {
            const b = await this.host.loadLib();
            if (generation !== this.storeGeneration)
                return;
            const name = b.normalizeMessageContent(stored.message)?.eventMessage?.name;
            if (name)
                event.eventName = name;
        }
        if (redelivered?.redelivery) {
            if (this.host.isReady?.() === false) {
                redelivered.redelivery.held = true;
                return;
            }
            redelivered.redelivery.announced = true;
        }
        callback(event);
    }
    handleGroupParticipantsUpdate(event) {
        const kind = event.action === 'add' ? 'join' : event.action === 'remove' ? 'leave' : undefined;
        if (!kind || !event.id) {
            return;
        }
        const entries = Array.isArray(event.participants) ? event.participants : [];
        const participantIds = entries
            .map(entry => this.toNeutralGroupParticipantId(entry))
            .filter((jid) => jid !== null);
        const groupId = this.host.toNeutralJid(event.id);
        this.groupAcks.membershipChanged(groupId);
        const payload = {
            kind,
            groupId,
            participantIds,
            timestamp: Math.floor(Date.now() / 1000),
        };
        const actor = event.authorPn ?? event.author;
        if (actor) {
            payload.actorId = this.host.toNeutralJid(actor);
        }
        this.host.getOnGroupEvent()?.(payload);
        if (kind === 'leave')
            this.forgetLeavers(groupId, entries);
    }
    forgetLeavers(groupId, entries) {
        try {
            this.groupAcks.forget(groupId, entries.flatMap(entry => this.groupParticipantForms(entry)));
        }
        catch (error) {
            this.host.logger.warn('Dropping a departed member from the group acks failed', {
                groupId,
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }
    handleGroupsUpsert(groups) {
        const selfJid = this.host.normalizedSelfJid();
        if (!selfJid) {
            return;
        }
        const isSelf = this.selfMatcher();
        for (const group of Array.isArray(groups) ? groups : []) {
            if (!group ||
                ((isSelf(group.authorPn) || isSelf(group.author)) && (isSelf(group.ownerPn) || isSelf(group.owner)))) {
                continue;
            }
            this.handleGroupParticipantsUpdate({
                id: group.id,
                author: group.author,
                authorPn: group.authorPn,
                action: 'add',
                participants: [selfJid],
            });
        }
    }
    handleGroupJoinRequest(event) {
        if (event.action !== 'created' || !event.id) {
            return;
        }
        const participant = event.participantPn ?? event.participant;
        if (!participant) {
            return;
        }
        const payload = {
            kind: 'join_request',
            groupId: this.host.toNeutralJid(event.id),
            participantIds: [this.host.toNeutralJid(participant)],
            timestamp: Math.floor(Date.now() / 1000),
        };
        const actor = event.authorPn ?? event.author;
        if (actor) {
            payload.actorId = this.host.toNeutralJid(actor);
        }
        this.host.getOnGroupEvent()?.(payload);
    }
    handleGroupsUpdate(updates) {
        for (const update of Array.isArray(updates) ? updates : []) {
            if (!update?.id) {
                continue;
            }
            if ('participants' in update || 'creation' in update || 'subjectTime' in update || 'owner' in update) {
                continue;
            }
            const changes = {};
            if (typeof update.subject === 'string')
                changes.subject = update.subject;
            if (typeof update.desc === 'string')
                changes.description = update.desc;
            if (typeof update.announce === 'boolean')
                changes.announce = update.announce;
            if (typeof update.restrict === 'boolean')
                changes.locked = update.restrict;
            const payload = {
                kind: 'update',
                groupId: this.host.toNeutralJid(update.id),
                participantIds: [],
                changes,
                timestamp: Math.floor(Date.now() / 1000),
            };
            const actor = update.authorPn ?? update.author;
            if (actor) {
                payload.actorId = this.host.toNeutralJid(actor);
            }
            this.host.getOnGroupEvent()?.(payload);
        }
    }
    handleCallEvents(calls) {
        for (const call of Array.isArray(calls) ? calls : []) {
            if (!call || !call.id || !call.from) {
                continue;
            }
            if (call.status !== 'offer') {
                this.reportCallOutcome(call);
                continue;
            }
            if (call.offline) {
                continue;
            }
            const selfJid = this.host.normalizedSelfJid();
            if (selfJid) {
                const self = this.host.toNeutralJid(selfJid);
                if (this.host.toNeutralJid(call.from) === self || this.host.toNeutralJid(call.chatId) === self) {
                    continue;
                }
            }
            const published = {
                from: this.host.toNeutralJid(call.callerPn ?? call.from),
                isVideo: call.isVideo === true,
                isGroup: call.isGroup === true,
            };
            const rejection = this.rejections.get(call.id);
            if (this.isPending(call.id, rejection) &&
                (rejection?.entry.callFrom === call.from || rejection?.entry.from === published.from)) {
                continue;
            }
            if (!this.cacheLiveCall(call.id, call.from, published)) {
                continue;
            }
            const payload = {
                callId: call.id,
                from: this.host.toNeutralJid(call.callerPn ?? call.from),
                isVideo: call.isVideo === true,
                isGroup: call.isGroup === true,
                timestamp: call.date instanceof Date && !Number.isNaN(call.date.getTime())
                    ? Math.floor(call.date.getTime() / 1000)
                    : Math.floor(Date.now() / 1000),
            };
            this.host.getOnCall()?.(payload);
        }
    }
    reportCallOutcome(call) {
        if (call.status === 'terminate') {
            const rejection = this.rejections.get(call.id);
            if (rejection)
                rejection.ended = true;
            this.liveCalls.delete(call.id);
            return;
        }
        const outcome = CALL_OUTCOMES[call.status];
        if (!outcome)
            return;
        const rejection = this.rejections.get(call.id);
        const live = this.liveCalls.get(call.id) ?? (this.isPending(call.id, rejection) ? rejection?.entry : undefined);
        this.rejections.delete(call.id);
        this.liveCalls.delete(call.id);
        if (call.offline)
            return;
        if (!live)
            return;
        this.host.getOnCallOutcome()?.({
            callId: call.id,
            from: this.host.toNeutralJid(call.callerPn ?? call.from),
            outcome,
            isVideo: call.isVideo === true,
            isGroup: call.isGroup === true,
            timestamp: call.date instanceof Date && !Number.isNaN(call.date.getTime())
                ? Math.floor(call.date.getTime() / 1000)
                : Math.floor(Date.now() / 1000),
        });
    }
    handlePresenceUpdate(update) {
        const report = this.host.getOnPresenceUpdate();
        if (!report || !update?.id || !update.presences)
            return;
        const participants = [];
        for (const [participant, data] of Object.entries(update.presences)) {
            const state = data?.lastKnownPresence;
            if (!state || !PRESENCE_STATES.has(state))
                continue;
            participants.push({
                id: this.host.toNeutralJid(participant),
                state,
                ...(typeof data.lastSeen === 'number' && Number.isFinite(data.lastSeen) ? { lastSeen: data.lastSeen } : {}),
            });
        }
        if (participants.length === 0)
            return;
        const groupOnlineCount = Object.values(update.presences).find(p => typeof p?.groupOnlineCount === 'number')?.groupOnlineCount;
        this.host.getOnPresenceUpdate()?.({
            chatId: this.host.toNeutralJid(update.id),
            participants,
            ...(typeof groupOnlineCount === 'number' ? { groupOnlineCount } : {}),
        });
    }
    cacheLiveCall(callId, callFrom, published) {
        const now = Date.now();
        for (const [id, entry] of this.liveCalls) {
            if (entry.expiresAt <= now) {
                this.liveCalls.delete(id);
            }
        }
        const isNewCall = !this.liveCalls.has(callId);
        this.rejections.delete(callId);
        this.liveCalls.set(callId, { callFrom, expiresAt: now + BaileysEvents.LIVE_CALL_TTL_MS, ...published });
        return isNewCall;
    }
    isPending(callId, rejection) {
        return (rejection !== undefined && this.rejections.get(callId) === rejection && this.liveCalls.clears === rejection.clears);
    }
    async rejectCall(callId) {
        const entry = this.liveCalls.get(callId);
        if (!entry || entry.expiresAt <= Date.now()) {
            this.liveCalls.delete(callId);
            throw new call_not_found_error_1.CallNotFoundError(callId);
        }
        const sock = this.host.getSocketOrNull();
        if (!sock) {
            throw new engine_not_ready_error_1.EngineNotReadyError('Cannot reject a call before the engine is initialized.');
        }
        this.liveCalls.delete(callId);
        const rejection = { entry, clears: this.liveCalls.clears, ended: false };
        this.rejections.set(callId, rejection);
        let current;
        try {
            await (0, baileys_query_deadline_1.withQueryDeadline)(sock.rejectCall(callId, entry.callFrom), baileys_query_deadline_1.BAILEYS_QUERY_BUDGET_MS, 'WhatsApp did not confirm the call rejection in time');
            current = this.isPending(callId, rejection);
        }
        catch (err) {
            if (!rejection.ended &&
                this.isPending(callId, rejection) &&
                !this.liveCalls.has(callId) &&
                entry.expiresAt > Date.now()) {
                this.liveCalls.set(callId, entry);
            }
            throw err;
        }
        finally {
            if (this.rejections.get(callId) === rejection)
                this.rejections.delete(callId);
        }
        if (!current)
            return;
        this.host.getOnCallOutcome()?.({
            callId,
            from: entry.from,
            outcome: 'rejected',
            isVideo: entry.isVideo,
            isGroup: entry.isGroup,
            timestamp: Math.floor(Date.now() / 1000),
        });
    }
    groupParticipantForms(entry) {
        if (typeof entry === 'string')
            return entry ? [entry] : [];
        if (!entry || typeof entry !== 'object')
            return [];
        const e = entry;
        return [e.id, e.lid, e.phoneNumber].filter((v) => typeof v === 'string' && v.length > 0);
    }
    toNeutralGroupParticipantId(entry) {
        if (typeof entry === 'string') {
            return entry ? this.host.toNeutralJid(entry) : null;
        }
        if (entry && typeof entry === 'object') {
            const e = entry;
            const jid = [e.phoneNumber, e.id, e.lid].find((v) => typeof v === 'string' && v.length > 0);
            return jid ? this.host.toNeutralJid(jid) : null;
        }
        return null;
    }
    async downloadInboundMediaCapped(msg, maxBytes) {
        let stream;
        const abort = new AbortController();
        const abortReason = () => abort.signal.reason instanceof Error ? abort.signal.reason : new Error('inbound media download aborted');
        let timedOut = false;
        let releaseSlot = () => undefined;
        const deadlinePassed = new Promise(resolve => {
            releaseSlot = () => resolve(Buffer.alloc(0));
        });
        const body = async () => {
            if (timedOut || abort.signal.aborted) {
                return Buffer.alloc(0);
            }
            const b = await this.host.loadLib();
            const assertWhatsAppSource = (m) => {
                if (!isWhatsAppMediaSource(b, m.message)) {
                    throw new Error('Inbound media address is not a WhatsApp media host; not fetched');
                }
                return m;
            };
            assertWhatsAppSource(msg);
            const sock = this.host.getSocket();
            const dispatcher = this.host.getFetchDispatcher();
            const requestReupload = async (m) => {
                if (abort.signal.aborted) {
                    throw abortReason();
                }
                let onAbort;
                const unanswered = this.unansweredReuploads.get(sock) ?? 0;
                if (unanswered >= MAX_UNANSWERED_REUPLOADS) {
                    throw new Error('Too many media re-uploads are unanswered on this connection; not asking again');
                }
                this.unansweredReuploads.set(sock, unanswered + 1);
                const reupload = (async () => sock.updateMediaMessage(m))();
                const answered = () => {
                    this.unansweredReuploads.set(sock, (this.unansweredReuploads.get(sock) ?? 1) - 1);
                };
                void reupload.then(answered, answered);
                const updated = await new Promise((resolve, reject) => {
                    onAbort = () => reject(abortReason());
                    abort.signal.addEventListener('abort', onAbort, { once: true });
                    reupload.then(resolve, reject);
                }).finally(() => {
                    if (onAbort)
                        abort.signal.removeEventListener('abort', onAbort);
                });
                if (abort.signal.aborted) {
                    throw abortReason();
                }
                return assertWhatsAppSource(updated);
            };
            let reuploaded;
            const reuploadRequest = (m) => (reuploaded ??= requestReupload(m));
            const fetchStream = async (m) => (await b.downloadMediaMessage(m, 'stream', { options: { ...(dispatcher ? { dispatcher } : {}), signal: abort.signal } }, { logger: (0, baileys_logger_1.createSilentLogger)(), reuploadRequest }));
            try {
                stream = await fetchStream(msg).catch(async (error) => {
                    if (reuploaded || !isExpiredMediaAddress(error))
                        throw error;
                    return fetchStream(await reuploadRequest(msg));
                });
                if (timedOut || abort.signal.aborted) {
                    stream.destroy?.();
                    return Buffer.alloc(0);
                }
                const chunks = [];
                let total = 0;
                for await (const chunk of stream) {
                    if (timedOut || abort.signal.aborted) {
                        break;
                    }
                    total += chunk.length;
                    if (total > maxBytes) {
                        abort.abort(new Error('inbound media download exceeded size cap'));
                        stream.destroy?.();
                        return { overflowBytes: total };
                    }
                    chunks.push(chunk);
                }
                return Buffer.concat(chunks);
            }
            finally {
                if (!abort.signal.aborted) {
                    abort.abort();
                }
            }
        };
        const download = (0, inbound_media_cap_1.runUnderGlobalMediaGate)(() => {
            const run = body();
            run.catch(() => undefined);
            return Promise.race([run, deadlinePassed]);
        });
        return (0, inbound_media_cap_1.withInboundDownloadTimeout)(download, (0, inbound_media_cap_1.inboundMediaTimeoutMs)(), () => {
            timedOut = true;
            abort.abort(new Error('inbound media download timed out'));
            stream?.destroy?.();
            releaseSlot();
        });
    }
    async resolveInboundMedia(msg, contentType, content, b, skipMediaDownload, room) {
        if (!isBaileysMediaType(contentType)) {
            return undefined;
        }
        if (skipMediaDownload || !(0, inbound_media_cap_1.isMediaDownloadEnabled)()) {
            const normalizedContent = b.normalizeMessageContent(content) ?? content;
            const subMessage = mediaSubMessage(normalizedContent);
            return {
                mimetype: subMessage?.mimetype ?? '',
                filename: normalizedContent.documentMessage?.fileName ?? undefined,
                omitted: true,
                sizeBytes: (0, inbound_media_cap_1.coerceDeclaredSize)(subMessage?.fileLength),
            };
        }
        const normalizedContent = b.normalizeMessageContent(content) ?? content;
        const subMessage = mediaSubMessage(normalizedContent);
        const mimetype = subMessage?.mimetype ?? '';
        const filename = normalizedContent.documentMessage?.fileName ?? undefined;
        const maxBytes = (0, inbound_media_cap_1.inboundMediaMaxBytes)();
        const declared = (0, inbound_media_cap_1.coerceDeclaredSize)(subMessage?.fileLength);
        if (declared > maxBytes) {
            this.host.logger.warn('Inbound media declared size exceeds MEDIA_DOWNLOAD_MAX_BYTES; skipped download', {
                msgId: msg.key.id,
                sizeBytes: declared,
            });
            return { mimetype, filename, omitted: true, sizeBytes: declared };
        }
        try {
            const ticket = room?.ticket;
            if (ticket) {
                const granted = ticket.reserve();
                const yieldSlot = room?.yieldSlot ?? ((fn) => fn());
                if (!(granted === true || (granted !== false && (await yieldSlot(() => granted))))) {
                    this.host.logger.warn('No room for inbound media within the wait; emitting the omitted marker', {
                        msgId: msg.key.id,
                        sizeBytes: declared,
                    });
                    return { mimetype, filename, omitted: true, sizeBytes: declared };
                }
            }
            const buf = await this.downloadInboundMediaCapped(msg, maxBytes);
            if (buf === null) {
                this.host.logger.warn('Inbound media download passed MEDIA_DOWNLOAD_TIMEOUT_MS; emitting omitted marker', {
                    msgId: msg.key.id,
                    sizeBytes: declared,
                });
                return { mimetype, filename, omitted: true, sizeBytes: declared };
            }
            if (!Buffer.isBuffer(buf)) {
                const sizeBytes = buf.overflowBytes;
                this.host.logger.warn('Inbound media download exceeded MEDIA_DOWNLOAD_MAX_BYTES; emitting omitted marker', {
                    msgId: msg.key.id,
                    sizeBytes,
                });
                return { mimetype, filename, omitted: true, sizeBytes };
            }
            return (0, inbound_media_cap_1.capInboundMedia)({
                mimetype,
                filename,
                sizeBytes: buf.byteLength,
                toBase64: () => buf.toString('base64'),
            });
        }
        catch (err) {
            this.host.logger.warn('Inbound media download failed; emitting the omitted marker', {
                error: err instanceof Error ? err.message : String(err),
                msgId: msg.key.id,
            });
            return { mimetype, filename, omitted: true, sizeBytes: declared };
        }
    }
    async mapMessage(msg, contentType, opts) {
        const b = await this.host.loadLib();
        const content = msg.message ?? {};
        const normalized = b.normalizeMessageContent(content) ?? content;
        const body = (0, baileys_message_mapper_1.extractBaileysBody)(normalized);
        const location = (0, baileys_message_mapper_1.extractBaileysLocation)(normalized, contentType);
        const context = (0, baileys_message_mapper_1.extractBaileysContext)(normalized);
        const skipMedia = opts?.skipMediaDownload === true || this.dropsAsEphemeral(msg, context.ephemeralDuration);
        const media = await this.resolveInboundMedia(msg, contentType, content, b, skipMedia, opts);
        const commerce = (0, baileys_message_mapper_1.extractBaileysCommerce)(normalized, contentType);
        const button = (0, baileys_message_mapper_1.extractBaileysButtonReply)(normalized, contentType);
        const buttons = (0, baileys_message_mapper_1.extractBaileysButtons)(normalized, contentType);
        return (0, baileys_message_mapper_1.buildIncomingMessageFromBaileys)({
            id: msg.key.id ?? '',
            remoteJid: msg.key.remoteJid,
            fromMe: msg.key.fromMe === true,
            participant: (0, baileys_message_mapper_1.keyParticipant)(msg.key),
            body,
            contentType,
            isPtt: normalized.audioMessage?.ptt === true,
            timestamp: (0, baileys_history_1.toUnixSeconds)(msg.messageTimestamp),
            pushName: msg.pushName ?? undefined,
            selfJid: this.host.normalizedSelfJid(),
            media,
            location,
            quotedMessage: context.quotedMessage,
            order: commerce.order,
            product: commerce.product,
            poll: (0, baileys_message_mapper_1.extractBaileysPoll)(normalized),
            button,
            buttons,
            isCatalogShare: (0, baileys_message_mapper_1.isBaileysCatalogShare)(normalized),
            ephemeralDuration: context.ephemeralDuration,
            mentionedJids: context.mentionedJids,
            isForwarded: context.isForwarded,
            forwardingScore: context.forwardingScore,
            backgroundArgb: context.backgroundArgb,
            font: context.font,
            album: (0, baileys_message_mapper_1.extractBaileysAlbum)(content),
            hdCopyOf: (0, baileys_message_mapper_1.extractBaileysHdCopy)(content),
        }, jid => this.host.toNeutralJid(jid));
    }
    async processPollVote(b, msg, remoteJid, chatJid, content, generation, opts = {}) {
        try {
            const pollUpdate = content?.pollUpdateMessage;
            const targetId = pollUpdate?.pollCreationMessageKey?.id;
            const encPayload = (0, baileys_secret_payload_1.bytesOf)(pollUpdate?.vote?.encPayload);
            const encIv = (0, baileys_secret_payload_1.bytesOf)(pollUpdate?.vote?.encIv);
            if (!targetId ||
                !encPayload ||
                !encIv ||
                !(0, baileys_secret_payload_1.hasSecretPayloadBounds)(encIv, encPayload, { allowEmptyPlaintext: true })) {
                this.host.logger.debug('Cannot read poll vote: missing creation key or ciphertext', {
                    action: 'baileys_poll_vote_unreadable',
                    msgId: msg.key.id ?? 'unknown',
                    targetId: targetId ?? 'unknown',
                });
                return;
            }
            let original;
            const clears = this.host.accountClears?.();
            try {
                original = await this.readTarget(targetId, 'reading the poll a vote targets', true);
            }
            catch (error) {
                if (!(error instanceof StoreUnreadable))
                    throw error;
                if (clears === this.host.accountClears?.())
                    this.keepUnread(msg, opts, error.cause, targetId);
                return;
            }
            if (generation !== this.storeGeneration)
                return;
            const secret = (0, baileys_secret_payload_1.messageSecretOf)(original?.message);
            const normalizedPoll = original?.message
                ? (b.normalizeMessageContent(original.message) ?? original.message)
                : undefined;
            const rawPoll = (0, baileys_message_mapper_1.extractBaileysRawPoll)(normalizedPoll);
            if (!original ||
                !secret ||
                !(0, baileys_secret_payload_1.hasSecretPayloadBounds)(encIv, encPayload, { secret, allowEmptyPlaintext: true }) ||
                !rawPoll) {
                this.host.logger.debug('Cannot read poll vote: target poll is missing, not a poll, or has no secret', {
                    action: 'baileys_poll_vote_unreadable',
                    msgId: msg.key.id ?? 'unknown',
                    targetId,
                });
                return;
            }
            const decrypted = this.decryptPollVoteWithCandidates(b, { encPayload, encIv }, { pollMsgId: targetId, pollEncKey: secret }, original.key, msg.key);
            if (!decrypted) {
                this.host.logger.debug('A poll vote did not authenticate against its poll', {
                    action: 'baileys_poll_vote_unauthentic',
                    msgId: msg.key.id ?? 'unknown',
                    targetId,
                });
                return;
            }
            const ownListPoll = original.key.fromMe === true && !!original.key.remoteJid?.endsWith('@broadcast');
            if (this.readsAsForeign(original.key, msg.key, false, 'reaction') ||
                (ownListPoll && (0, wa_id_1.chatKind)(remoteJid) !== 'individual')) {
                this.host.logger.warn('Dropping a poll vote sent in a chat other than its poll', {
                    action: 'baileys_poll_vote_cross_chat',
                    msgId: msg.key.id ?? 'unknown',
                    targetId,
                });
                return;
            }
            const selectedOptions = this.resolvePollVoteOptions(rawPoll.options, decrypted.selectedOptions);
            if (!selectedOptions) {
                this.host.logger.debug('Skipping poll vote carrying an unrecognized option hash', {
                    action: 'baileys_poll_vote_unknown_option',
                    msgId: msg.key.id ?? 'unknown',
                    targetId,
                });
                return;
            }
            const timestampMs = this.toPollVoteTimestampMs(pollUpdate?.senderTimestampMs, msg.messageTimestamp);
            const voterRaw = (0, baileys_message_mapper_1.keyParticipant)(msg.key) ?? (msg.key.fromMe === true ? this.host.normalizedSelfJid() : remoteJid);
            const voterId = this.host.toNeutralJid(voterRaw);
            if (!voterId) {
                this.host.logger.debug('Skipping poll vote with empty voter id', {
                    action: 'baileys_poll_vote_empty_voter',
                    msgId: msg.key.id ?? 'unknown',
                    targetId,
                });
                return;
            }
            const pollName = rawPoll.name ? (0, message_mapper_1.boundPollText)(rawPoll.name) : '';
            const event = {
                pollMessageId: targetId,
                chatId: this.host.toNeutralJid(chatJid),
                voterId,
                selectedOptions,
                ...(pollName ? { pollName } : {}),
                timestamp: Math.floor(timestampMs / 1000),
                timestampMs,
            };
            this.announceWhenHandedOn(targetId, undefined, () => {
                if (opts.redelivery)
                    opts.redelivery.announced = true;
                this.host.getOnPollVote()?.(event);
            }, false, opts.redelivery);
        }
        catch (error) {
            this.host.logger.debug('Could not process poll vote', {
                action: 'baileys_poll_vote_failed',
                msgId: msg.key.id ?? 'unknown',
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }
    ownBareJids() {
        const user = this.host.getSocketOrNull()?.user;
        return [user?.id, user?.lid].filter((jid) => !!jid).map(baileys_secret_payload_1.withoutDevice);
    }
    decryptionSenderForms(key, own) {
        const expanded = (0, baileys_secret_payload_1.senderForms)(key, own).flatMap(jid => {
            const { kind } = (0, wa_id_1.parseWaId)(jid);
            if (kind === 'lid') {
                const neutral = this.host.toNeutralJid(jid);
                const phone = neutral.endsWith('@c.us') ? (0, wa_id_1.userPart)(neutral) : this.host.resolvePhone?.(jid);
                return phone ? [jid, `${(0, wa_id_1.userPart)(phone)}@s.whatsapp.net`] : [jid];
            }
            if (kind === 'user') {
                const lid = this.host.lidOf?.(jid);
                return lid ? [jid, `${(0, wa_id_1.userPart)(lid)}@lid`] : [jid];
            }
            return [jid];
        });
        return [...new Set(expanded)];
    }
    decryptPollVoteWithCandidates(b, vote, ctx, pollKey, voteKey) {
        const own = this.ownBareJids();
        const creators = this.decryptionSenderForms(pollKey, own);
        const voters = this.decryptionSenderForms(voteKey, own);
        for (const pollCreatorJid of creators) {
            for (const voterJid of voters) {
                try {
                    return b.decryptPollVote(vote, { ...ctx, pollCreatorJid, voterJid });
                }
                catch {
                }
            }
        }
        return undefined;
    }
    resolvePollVoteOptions(rawOptions, selectedHashes) {
        if (!selectedHashes?.length)
            return [];
        const byHash = new Map();
        for (const option of rawOptions) {
            const digest = (0, node_crypto_1.createHash)('sha256').update(option).digest('hex');
            if (!byHash.has(digest))
                byHash.set(digest, option);
        }
        const resolved = [];
        const seen = new Set();
        for (const bytes of selectedHashes) {
            const hex = Buffer.from(bytes).toString('hex');
            const matched = byHash.get(hex);
            if (matched === undefined)
                return undefined;
            if (seen.has(hex))
                continue;
            seen.add(hex);
            resolved.push(matched);
        }
        return (0, message_mapper_1.boundPollOptions)(resolved);
    }
    toPollVoteTimestampMs(senderTimestampMs, fallbackSeconds) {
        if (senderTimestampMs != null) {
            const ms = typeof senderTimestampMs === 'number'
                ? senderTimestampMs
                : typeof senderTimestampMs === 'object'
                    ? typeof senderTimestampMs.toNumber === 'function'
                        ? senderTimestampMs.toNumber()
                        : Number.NaN
                    : Number(senderTimestampMs);
            if (Number.isFinite(ms) && ms > 0)
                return Math.floor(ms);
        }
        const msgSeconds = (0, baileys_history_1.toUnixSeconds)(fallbackSeconds);
        return msgSeconds > 0 ? msgSeconds * 1000 : Date.now();
    }
    toEditUnixSeconds(timestampMs, fallback) {
        if (timestampMs == null)
            return (0, baileys_history_1.toUnixSeconds)(fallback);
        const milliseconds = typeof timestampMs === 'number' ? timestampMs : timestampMs.toNumber();
        return Number.isFinite(milliseconds) ? Math.floor(milliseconds / 1000) : (0, baileys_history_1.toUnixSeconds)(fallback);
    }
}
exports.BaileysEvents = BaileysEvents;
//# sourceMappingURL=baileys-events.js.map