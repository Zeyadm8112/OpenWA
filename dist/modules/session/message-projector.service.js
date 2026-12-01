"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.MessageProjector = exports.PARKED_CHANGES_SHUTDOWN_PASS_MS = exports.PARKED_VARIANTS_MAX = exports.PARKED_CHANGE_MAX_AGE_MS = exports.PARKED_CHANGES_MAX = exports.LAST_ACTIVE_WRITE_WINDOW_MS = exports.PERSIST_RETRY_DELAY_MS = exports.ACK_RECONCILE_DELAY_MS = void 0;
const node_crypto_1 = require("node:crypto");
const lid_mapping_store_service_1 = require("../../engine/identity/lid-mapping-store.service");
const wa_id_1 = require("../../engine/identity/wa-id");
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const typeorm_1 = require("@nestjs/typeorm");
const typeorm_2 = require("typeorm");
const session_entity_1 = require("./entities/session.entity");
const message_row_judgement_1 = require("./message-row-judgement");
const message_entity_1 = require("../message/entities/message.entity");
const engine_registry_service_1 = require("../../engine/engine-registry.service");
const keyed_mutation_queue_1 = require("../../common/utils/keyed-mutation-queue");
const shared_connection_1 = require("../../common/utils/shared-connection");
const session_write_scope_1 = require("../../common/utils/session-write-scope");
const session_lid_resolver_service_1 = require("./session-lid-resolver.service");
const session_ownership_service_1 = require("./session-ownership.service");
const message_row_mapper_1 = require("./message-row.mapper");
const message_mutation_projector_1 = require("./message-mutation-projector");
const message_change_park_1 = require("./message-change-park");
const recovery_queue_1 = require("../../common/utils/recovery-queue");
const received_row_1 = require("./received-row");
const webhook_reconciler_service_1 = require("../webhook/webhook-reconciler.service");
const message_mutation_guard_1 = require("./message-mutation-guard");
const message_metadata_1 = require("../message/message-metadata");
const message_history_projector_1 = require("./message-history-projector");
const db_errors_1 = require("../../common/utils/db-errors");
const feature_flags_1 = require("../../config/feature-flags");
const status_store_service_1 = require("../status-store/status-store.service");
const chat_media_archive_service_1 = require("../chat-media/chat-media-archive.service");
const automation_rules_service_1 = require("../automation/automation-rules.service");
const incoming_status_1 = require("../status-store/incoming-status");
const inbound_redelivery_1 = require("../../engine/interfaces/inbound-redelivery");
const baileys_message_store_service_1 = require("../../engine/adapters/baileys-message-store.service");
const baileys_chat_state_store_service_1 = require("../../engine/adapters/baileys-chat-state-store.service");
const inbound_room_1 = require("./inbound-room");
const logger_service_1 = require("../../common/services/logger.service");
const events_gateway_1 = require("../events/events.gateway");
const webhook_service_1 = require("../webhook/webhook.service");
const hooks_1 = require("../../core/hooks");
const message_status_util_1 = require("../message/message-status.util");
const hook_results_1 = require("../../core/hooks/hook-results");
exports.ACK_RECONCILE_DELAY_MS = 750;
exports.PERSIST_RETRY_DELAY_MS = 300;
exports.LAST_ACTIVE_WRITE_WINDOW_MS = 30_000;
const EDITED_MARKS_KEPT_PER_SESSION = 500;
const snapshotInFlight = (entry, rowMarked = false) => ({
    revoked: entry?.revoked === true,
    revokeAnnounced: entry?.revokeAnnounced === true,
    editedBody: entry?.editedBody,
    edited: entry?.edited === true,
    rowMarked,
});
const sameInFlightSnapshot = (a, b) => a.revoked === b.revoked &&
    a.revokeAnnounced === b.revokeAnnounced &&
    a.editedBody === b.editedBody &&
    a.edited === b.edited &&
    a.rowMarked === b.rowMarked;
exports.PARKED_CHANGES_MAX = recovery_queue_1.RECOVERY_MAX_RECORDS.change;
exports.PARKED_CHANGE_MAX_AGE_MS = recovery_queue_1.RECOVERY_MAX_AGE_MS;
exports.PARKED_VARIANTS_MAX = 4;
function unlinkedAt(raw) {
    try {
        const at = new Date(JSON.parse(raw).before);
        return Number.isNaN(at.getTime()) ? undefined : at;
    }
    catch {
        return undefined;
    }
}
const FORGOTTEN_AT_UNLINK = new Set([
    'message',
    'copy',
    'blank',
    'text',
    'remove',
    'chat-state',
]);
const KEPT_INBOUND_LOSS = {
    message: [
        'A message kept until its stored target could be read could not be kept any longer',
        'message_inbound_lost',
    ],
    copy: ['The stored copy of a message the database refused could not be kept any longer', 'message_copy_lost'],
    blank: [
        'A delete of the stored copy of a message could not be kept any longer: its deleted text may survive in the copy',
        'message_copy_blank_lost',
    ],
    text: ['An edit of the stored copy of a message could not be kept any longer', 'message_copy_edit_lost'],
    remove: [
        'The removal of a stored copy a conflicting message left could not be kept any longer: the copy stays',
        'message_copy_remove_lost',
    ],
    story: [
        'A received status the database refused could not be kept any longer: it is not stored or announced',
        'status_ingest_lost',
    ],
    forward: [
        'The replace of a forward placeholder could not be kept any longer: the row stays a forward with no content',
        'message_forward_replace_lost',
    ],
    'story-removal': [
        'A status its poster deleted could not be removed: it stays listed until it expires',
        'status_removal_lost',
    ],
    'chat-state': [
        "A chat's pin, mute, archive or deletion mark the database refused could not be kept any longer",
        'chat_state_write_lost',
    ],
    wipe: [
        'What an unlinked account left in the stored messages and chat states could not be cleared: the next account may see it',
        'message_store_wipe_lost',
    ],
};
exports.PARKED_CHANGES_SHUTDOWN_PASS_MS = 1_000;
const refOfSource = (source) => ({
    chatId: source.chatId,
    direction: source.fromMe === undefined ? undefined : source.fromMe ? message_entity_1.MessageDirection.OUTGOING : message_entity_1.MessageDirection.INCOMING,
    author: source.author,
});
const quoteOf = (m) => ({ chatId: m.chatId, body: m.body });
const FIELDS_KEPT_FROM_ENGINE = {
    id: 'string',
    chatId: 'string',
    from: 'string',
    to: 'string',
    fromMe: 'boolean',
    timestamp: 'number',
    type: 'string',
    author: 'string',
    isGroup: 'boolean',
    kind: 'string',
    isLidSender: 'boolean',
    ephemeralDuration: 'number',
};
const KEPT_FIELDS = Object.keys(FIELDS_KEPT_FROM_ENGINE);
const identityOf = (message) => Object.fromEntries(KEPT_FIELDS.map(field => [field, message[field]]));
const deletedPlaceholder = (message) => {
    const { media, quotedMessage, call, buttons, button, location, order, product, poll, mentionedIds, isForwarded, forwardingScore, ...kept } = message;
    return { ...kept, body: '', type: 'revoked' };
};
const refOf = (m) => ({
    chatId: m.chatId,
    direction: m.fromMe ? message_entity_1.MessageDirection.OUTGOING : message_entity_1.MessageDirection.INCOMING,
    author: m.author,
});
const engineIdentityOf = (m) => ({
    chatId: m.chatId,
    fromMe: m.fromMe,
    author: m.author,
    from: m.from,
    to: m.to,
});
const endsRewritten = (engine, filed) => engine.from !== filed.from || engine.to !== filed.to;
const asFiled = (claim, filed) => filed.chatId === claim.chatId && filed.fromMe === claim.fromMe && filed.author === claim.author
    ? claim
    : { ...claim, filedAs: { chatId: filed.chatId, fromMe: filed.fromMe, author: filed.author } };
const engineRefFor = (engine, filed, ends) => !ends &&
    engine.chatId === filed.chatId &&
    engine.direction === filed.direction &&
    (engine.author ?? null) === (filed.author ?? null)
    ? null
    : { chatId: engine.chatId, direction: engine.direction, author: engine.author ?? null };
const persistedRow = (row) => {
    const { engineRef, ...rest } = row;
    return rest;
};
const claimOf = (m) => ({
    kind: 'edit',
    chatId: m.chatId,
    fromMe: m.fromMe,
    author: m.author,
});
class InboundTurn {
    engine;
    entry;
    room;
    s;
    state = 'pending';
    outcome = (0, inbound_room_1.deferred)();
    emitted = (0, inbound_room_1.deferred)();
    hookGate = (0, inbound_room_1.deferred)();
    preparing;
    constructor(engine, entry, room, s) {
        this.engine = engine;
        this.entry = entry;
        this.room = room;
        this.s = s;
    }
    get revoked() {
        return this.entry.revoked === true;
    }
    prepareIdentity(pending) {
        this.preparing = Promise.race([pending, this.outcome.promise.then(() => undefined)]);
    }
    reserve() {
        if (!this.s || !this.room || this.state === 'dropped')
            return false;
        if (this.preparing) {
            const preparing = this.preparing;
            return preparing.then(() => {
                if (this.preparing === preparing)
                    this.preparing = undefined;
                return this.reserve();
            });
        }
        if (this.entry.revoked)
            return this.giveUp();
        return this.s.granted || this.room.wait(this.s).then(granted => granted && !this.entry.revoked);
    }
    giveUp() {
        if (this.s && !this.s.granted) {
            this.s.abandoned = true;
            this.s.grant.resolve(false);
        }
        return false;
    }
    holdUntil(p) {
        this.s?.holds.push(p.catch(() => undefined));
    }
    emit(job) {
        if (this.state !== 'pending')
            return;
        this.state = 'emitted';
        this.emitted.resolve();
        this.outcome.resolve(job);
    }
    drop() {
        if (this.state !== 'pending')
            return;
        this.state = 'dropped';
        this.outcome.resolve(null);
        this.emitted.resolve();
        this.giveUp();
    }
}
let MessageProjector = class MessageProjector {
    messageRepository;
    sessionRepository;
    engines;
    eventsGateway;
    webhookService;
    hookManager;
    statusStore;
    lidResolver;
    configService;
    chatMediaArchive;
    automationRules;
    lidMappingStore;
    ownership;
    baileysMessageStore;
    chatStateStore;
    logger = (0, logger_service_1.createLogger)('MessageProjector');
    messageMutations = new keyed_mutation_queue_1.KeyedMutationQueue((key, err) => {
        this.logger.error(`Unexpected failure applying message mutation: ${key}`, String(err));
    });
    chatCommits = new keyed_mutation_queue_1.KeyedMutationQueue((key, err) => {
        this.logger.error(`Unexpected failure committing a message: ${key}`, String(err));
    });
    chatEmits = new keyed_mutation_queue_1.KeyedMutationQueue((key, err) => {
        this.logger.error(`Unexpected failure ordering a message: ${key}`, String(err));
    });
    rooms = new Map();
    tickets = new Map();
    inboundInFlight = new Map();
    markedEdited = new Map();
    lastActiveStamped = new WeakMap();
    mutationProjector;
    recovery;
    parkedFor = new Map();
    parking = new Map();
    parkSeq = 0;
    parkSteps = {
        outbox: change => this.parkedOutboxSteps(change),
        apply: change => this.onChain(change.sessionId, change.waMessageId, () => this.runSlots(change.sessionId, change.waMessageId, change.slots, {
            announce: change.restored || (change.engine !== undefined && this.engines.isLive(change.sessionId, change.engine)),
            owned: (0, session_ownership_service_1.nodeOwnsSession)(this.ownership, change.sessionId),
        })).finally(() => this.holdCopies(change.sessionId, change.waMessageId)),
        released: (change, reason) => this.releaseParked(change, reason),
    };
    constructor(messageRepository, sessionRepository, engines, eventsGateway, webhookService, hookManager, statusStore, lidResolver, configService, chatMediaArchive, automationRules, lidMappingStore, ownership, baileysMessageStore, chatStateStore) {
        this.messageRepository = messageRepository;
        this.sessionRepository = sessionRepository;
        this.engines = engines;
        this.eventsGateway = eventsGateway;
        this.webhookService = webhookService;
        this.hookManager = hookManager;
        this.statusStore = statusStore;
        this.lidResolver = lidResolver;
        this.configService = configService;
        this.chatMediaArchive = chatMediaArchive;
        this.automationRules = automationRules;
        this.lidMappingStore = lidMappingStore;
        this.ownership = ownership;
        this.baileysMessageStore = baileysMessageStore;
        this.chatStateStore = chatStateStore;
        const shared = this.webhookService.recoveryQueue?.();
        this.recovery =
            shared instanceof recovery_queue_1.RecoveryQueue
                ? shared
                : new recovery_queue_1.RecoveryQueue((0, recovery_queue_1.recoveryQueueOptions)(this.messageRepository.manager?.connection?.options?.type === 'postgres', (0, webhook_reconciler_service_1.resolveWebhookReconcilerOptions)().graceMs));
        this.webhookService.setSessionOwnership?.(sessionId => (0, session_ownership_service_1.nodeOwnsSession)(this.ownership, sessionId));
        this.chatStateStore?.onRefusedWrite(write => {
            const key = (0, received_row_1.keptInboundKey)(write.sessionId, write.chatId, 'chat-state', String(write.at));
            this.keepInbound(key, write.sessionId, write.chatId, JSON.stringify(write), 'chat-state', write.chatId);
        });
        this.mutationProjector = new message_mutation_projector_1.MessageMutationProjector(this.messageRepository, this.eventsGateway, this.webhookService, this.messageMutations, this.logger, (sessionId, waMessageId) => this.noteMarkedEdited(sessionId, waMessageId), this.lidMappingStore ? jid => this.lidMappingStore.findPhoneForLid(jid) : undefined, (sessionId, waMessageId) => this.announceChangedRow(sessionId, waMessageId), (sessionId, waMessageId, slots, error) => this.parkChange(sessionId, waMessageId, slots, error), (sessionId, waMessageId, slots) => this.settleParked(sessionId, waMessageId, slots), this.lidMappingStore ? phone => this.lidMappingStore.findLidsForPhone(phone) : undefined, this.lidMappingStore ? () => this.lidMappingStore.rowVetoes() : undefined, (sessionId, waMessageId) => this.rowPending(sessionId, waMessageId));
        this.recovery.register('receive', {
            encode: record => record instanceof received_row_1.ReceivedRow
                ? (0, received_row_1.journalReceivedRow)(record)
                : record instanceof received_row_1.KeptInbound
                    ? (0, received_row_1.journalKeptInbound)(record)
                    : undefined,
            decode: (key, value) => {
                const inbound = (0, received_row_1.restoredKeptInbound)(value);
                if (inbound) {
                    const { sessionId, messageId, raw, kind, targetId, since } = inbound;
                    if (kind === 'wipe')
                        this.hideUnlinked(sessionId, raw);
                    return new received_row_1.KeptInbound(key, sessionId, messageId, raw, kind, targetId, since, this.inboundSteps);
                }
                const restored = (0, received_row_1.restoredReceivedRow)(value);
                return restored
                    ? new received_row_1.ReceivedRow(key, restored.sessionId, restored.row, restored.direction, restored.since, this.rowSteps)
                    : undefined;
            },
        });
        this.recovery.register('history', {
            encode: record => (record instanceof received_row_1.KeptHistory ? (0, received_row_1.journalKeptHistory)(record) : undefined),
            decode: (key, value) => {
                const restored = (0, received_row_1.restoredKeptHistory)(value);
                if (!restored)
                    return undefined;
                for (const message of restored.messages) {
                    const id = `${restored.sessionId}:${message.id}`;
                    this.historyRows.set(id, (this.historyRows.get(id) ?? 0) + 1);
                }
                return new received_row_1.KeptHistory(key, restored.sessionId, restored.messages, restored.since, this.historySteps);
            },
        });
        this.recovery.register('change', {
            encode: record => (0, message_change_park_1.journalChange)(record),
            decode: (key, value) => this.restoreChange(key, value),
        });
        this.engines.onRetire((id, engine) => {
            for (const t of this.tickets.get(id) ?? [])
                if (t.engine === engine)
                    t.drop();
            this.deleteRoomIfIdle(id);
            if (!this.engines.has(id))
                this.markedEdited.delete(id);
        });
    }
    rowPending(sessionId, waMessageId) {
        return (this.recovery.get('send', (0, recovery_queue_1.sendRerunKey)(sessionId, waMessageId)) !== undefined ||
            this.recovery.get('receive', (0, recovery_queue_1.receivedRowKey)(sessionId, waMessageId)) !== undefined ||
            this.historyRows.has(`${sessionId}:${waMessageId}`));
    }
    rowSteps = {
        store: row => this.storeReceivedRow(row),
        released: (row, reason) => {
            if (!reason)
                return;
            this.logger.error('A received message the database refused could not be kept any longer and is not stored', undefined, {
                sessionId: row.sessionId,
                messageId: row.row.waMessageId,
                reason,
                action: 'message_row_lost',
            });
        },
    };
    inboundSteps = {
        redeliver: async (kept) => {
            if (kept.kind === 'wipe')
                return this.clearUnlinked(kept);
            if (kept.kind === 'chat-state') {
                if (this.keptBefore(kept))
                    return false;
                await this.chatStateStore?.replayWrite(JSON.parse(kept.raw));
                return true;
            }
            if (kept.kind === 'story' || kept.kind === 'story-removal') {
                return this.keptBefore(kept) ? false : this.applyKeptStory(kept);
            }
            if (kept.kind === 'forward') {
                const { echo, source } = JSON.parse(kept.raw);
                await new Promise((resolve, reject) => this.enqueueMessageMutation(kept.sessionId, echo.waMessageId, () => this.replaceForwardPlaceholderOnce(kept.sessionId, echo, source).then(resolve, reject)));
                return true;
            }
            const engine = this.engines.get(kept.sessionId);
            if (!engine || !(0, inbound_redelivery_1.handsBackInbound)(engine) || this.keptBefore(kept))
                return false;
            if (kept.kind === 'message')
                return engine.redeliverInbound(kept.raw);
            if (kept.kind !== 'copy')
                return engine.restoreStoredChange(kept.raw);
            const { sessionId, messageId } = kept;
            const key = `${sessionId}:${messageId}`;
            if (this.rowPending(sessionId, messageId) || this.parkedFor.get(key)?.length || this.parking.has(key))
                return false;
            const revoked = await this.messageRepository.exists({
                where: { sessionId, waMessageId: messageId, type: 'revoked' },
            });
            return engine.restoreStoredCopy(kept.raw, revoked, kept.since);
        },
        released: (kept, reason) => {
            if (!reason)
                return;
            const [message, action] = KEPT_INBOUND_LOSS[kept.kind];
            this.logger.error(message, undefined, {
                sessionId: kept.sessionId,
                messageId: kept.kind === 'message' ? kept.messageId : kept.targetId,
                reason,
                action,
            });
        },
    };
    keepUnreadInbound(sessionId, kept) {
        const key = (0, received_row_1.keptInboundKey)(sessionId, kept.messageId, 'message');
        this.keepInbound(key, sessionId, kept.messageId, kept.raw, 'message', kept.targetId);
    }
    historyRows = new Map();
    historySeq = 0;
    historySteps = {
        store: async (kept) => {
            await this.storeHistory(kept.sessionId, kept.messages, () => true);
            return true;
        },
        released: (kept, reason) => {
            for (const message of kept.messages) {
                const key = `${kept.sessionId}:${message.id}`;
                const held = (this.historyRows.get(key) ?? 1) - 1;
                if (held > 0)
                    this.historyRows.set(key, held);
                else
                    this.historyRows.delete(key);
            }
            if (!reason)
                return;
            this.logger.error('History messages the database refused could not be kept any longer and are not stored', undefined, {
                sessionId: kept.sessionId,
                count: kept.messages.length,
                reason,
                action: 'history_messages_lost',
            });
        },
    };
    keepHistory(sessionId, messages, error) {
        this.logger.warn('Keeping history messages the database refused, to store them once it answers', {
            sessionId,
            count: messages.length,
            error: error instanceof Error ? error.message : 'the database could not answer',
            action: 'history_messages_kept',
        });
        for (const message of messages) {
            const id = `${sessionId}:${message.id}`;
            this.historyRows.set(id, (this.historyRows.get(id) ?? 0) + 1);
        }
        const key = `${sessionId}:history:${Date.now()}:${this.historySeq++}`;
        this.recovery.park(key, new received_row_1.KeptHistory(key, sessionId, messages, Date.now(), this.historySteps));
    }
    keepStoredCopy(sessionId, kept) {
        const key = (0, received_row_1.keptInboundKey)(sessionId, kept.messageId, 'copy');
        this.keepInbound(key, sessionId, kept.messageId, kept.raw, 'copy', kept.messageId);
    }
    keepStoredWipe(sessionId, kept) {
        this.hideUnlinked(sessionId, kept.raw);
        this.keepInbound((0, received_row_1.keptInboundKey)(sessionId, '', 'wipe'), sessionId, '', kept.raw, 'wipe', undefined);
    }
    hideUnlinked(sessionId, raw) {
        const before = unlinkedAt(raw);
        if (!before)
            return;
        this.baileysMessageStore?.hideUpTo(sessionId, before);
        this.chatStateStore?.hideUpTo(sessionId, before);
    }
    async clearUnlinked(kept) {
        const before = unlinkedAt(kept.raw);
        if (!before)
            throw new Error('The kept clear of an unlinked account names no time');
        try {
            await this.baileysMessageStore?.clearSession(kept.sessionId, before);
            await this.chatStateStore?.clearSession(kept.sessionId, before);
        }
        catch (error) {
            this.logger.warn('Failed to clear the stored messages and chat states of an unlinked account', {
                sessionId: kept.sessionId,
                error: error instanceof Error ? error.message : String(error),
                action: 'baileys_clear_retry_failed',
            });
            throw error;
        }
        return true;
    }
    keepStoredChange(sessionId, kept) {
        const { kind } = kept;
        const key = (0, received_row_1.keptInboundKey)(sessionId, kept.messageId, kind, kept.changeId);
        this.keepInbound(key, sessionId, kept.changeId, kept.raw, kind, kept.messageId);
    }
    keepInbound(key, sessionId, messageId, raw, kind, targetId) {
        this.recovery.park(key, new received_row_1.KeptInbound(key, sessionId, messageId, raw, kind, targetId, Date.now(), this.inboundSteps));
    }
    forgetKeptInbound(sessionId) {
        for (const record of [...this.recovery.records('history')]) {
            if (record.sessionId === sessionId)
                this.recovery.settle('history', record.key);
        }
        for (const record of [...this.recovery.records('receive')]) {
            if (record instanceof received_row_1.KeptInbound && record.sessionId === sessionId && FORGOTTEN_AT_UNLINK.has(record.kind)) {
                this.recovery.settle('receive', record.key);
            }
        }
    }
    isStoredCopyKept(sessionId, messageId) {
        return this.recovery.get('receive', (0, received_row_1.keptInboundKey)(sessionId, messageId, 'copy')) !== undefined;
    }
    isChangeKept(sessionId, targetId) {
        for (const record of this.recovery.records('receive')) {
            if (record instanceof received_row_1.KeptInbound && record.sessionId === sessionId && record.targetId === targetId)
                return true;
        }
        return false;
    }
    keptBefore(kept) {
        if (!kept.targetId)
            return false;
        for (const record of this.recovery.records('receive')) {
            if (record === kept)
                return false;
            if (record instanceof received_row_1.KeptInbound && record.sessionId === kept.sessionId && record.targetId === kept.targetId) {
                return true;
            }
        }
        return false;
    }
    keepReceivedRow(sessionId, row, direction, error) {
        const data = Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined));
        const key = (0, recovery_queue_1.receivedRowKey)(sessionId, row.waMessageId ?? row.id);
        this.logger.warn('Keeping a received message the database refused, to store it once it answers', {
            sessionId,
            messageId: row.waMessageId,
            error: error instanceof Error ? error.message : String(error),
            action: 'message_row_kept',
        });
        this.recovery.park(key, new received_row_1.ReceivedRow(key, sessionId, data, direction, Date.now(), this.rowSteps));
    }
    async storeReceivedRow(record) {
        const { sessionId, direction } = record;
        const row = { ...record.row, createdAt: new Date(record.since) };
        const connection = this.messageRepository.manager?.connection;
        const writes = (0, session_write_scope_1.captureSessionWrites)(connection ?? this.messageRepository, sessionId);
        let stored;
        try {
            const result = await writes
                .write(() => this.messageRepository.insert(row))
                .finally(() => writes.close());
            stored = Object.assign(this.messageRepository.create(row), result.identifiers[0] ?? {}, result.generatedMaps?.[0] ?? {});
        }
        catch (error) {
            if ((0, db_errors_1.isUniqueViolation)(error))
                return true;
            throw error;
        }
        void this.hookManager
            .execute('message:persisted', { sessionId, message: persistedRow(stored) }, { sessionId, source: 'SessionService' })
            .catch(() => undefined);
        if (direction === 'incoming' || this.configService?.get('chatMedia.archiveOutbound', false) === true) {
            void this.chatMediaArchive?.archive(stored).catch(() => undefined);
        }
        return true;
    }
    forgetSession(sessionId) {
        this.automationRules?.forgetSession(sessionId);
        this.recovery.forget(sessionId);
    }
    settleParkedChanges(budgetMs = exports.PARKED_CHANGES_SHUTDOWN_PASS_MS) {
        return this.recovery.drain(budgetMs, ['session', 'send', 'receive', 'history', 'change']);
    }
    recoveryQueue() {
        return this.recovery;
    }
    retryParkedChanges() {
        return this.recovery.flush();
    }
    async parkChange(sessionId, waMessageId, slots, error, engine = this.engines.get(sessionId)) {
        if (!waMessageId || !(0, message_change_park_1.slotNames)(slots).length)
            return;
        const key = `${sessionId}:${waMessageId}`;
        const parking = this.parking.get(key) ?? [];
        this.parking.set(key, parking);
        parking.push(slots);
        this.holdCopies(sessionId, waMessageId);
        try {
            await this.keepChange(sessionId, waMessageId, slots, error, engine);
        }
        finally {
            parking.splice(parking.indexOf(slots), 1);
            if (!parking.length)
                this.parking.delete(key);
            this.holdCopies(sessionId, waMessageId);
        }
    }
    async keepChange(sessionId, waMessageId, slots, error, engine) {
        const key = `${sessionId}:${waMessageId}`;
        const records = this.parkedFor.get(key) ?? [];
        this.parkedFor.set(key, records);
        const touched = new Set();
        const content = (record) => Boolean(record.slots.edit || record.slots.reactions?.size || record.slots.acks);
        const recordFor = async (keptOf, by, kind) => {
            for (const record of records) {
                const kept = keptOf(record);
                if (kept !== false && (await this.claimsAgree(kept, by)))
                    return { record, agrees: true };
            }
            this.boundVariants(records, keptOf, kind);
            const free = records.find(record => keptOf(record) === false && (kind === 'revoke' ? !content(record) : !record.slots.revoke));
            if (free)
                return { record: free, agrees: false };
            const record = new message_change_park_1.ParkedChange(sessionId, waMessageId, engine, Date.now(), this.parkSteps, `${key}#${++this.parkSeq}`);
            records.push(record);
            return { record, agrees: false };
        };
        if (slots.revoke) {
            const by = slots.revoke.judge ?? slots.revoke.source;
            await this.supersedeKept(records, { revoke: slots.revoke });
            const { record, agrees } = await recordFor(r => (r.slots.revoke ? (r.slots.revoke.judge ?? r.slots.revoke.source) : false), by, 'revoke');
            const kept = record.slots.revoke;
            if (!agrees || !kept || (slots.revoke.announced && !kept.announced))
                record.slots.revoke = slots.revoke;
            touched.add(record);
        }
        const revoked = async (by) => {
            for (const { slots: kept } of records) {
                if (kept.revoke && (await this.claimsAgree(kept.revoke.judge ?? kept.revoke.source, by)))
                    return true;
            }
            return false;
        };
        if (slots.edit && !(await revoked(slots.edit.judge))) {
            const { record } = await recordFor(r => Boolean(r.slots.edit) && r.slots.edit.judge, slots.edit.judge, 'edit');
            record.slots.edit = slots.edit;
            touched.add(record);
        }
        for (const [sender, reaction] of slots.reactions ?? []) {
            if (await revoked(reaction.judge))
                continue;
            const { record } = await recordFor(r => r.slots.reactions?.has(sender) === true && r.slots.reactions.get(sender).judge, reaction.judge, 'reactions');
            (record.slots.reactions ??= new Map()).set(sender, reaction);
            touched.add(record);
        }
        if (slots.acks) {
            const { record } = await recordFor(r => Boolean(r.slots.acks) && r.slots.acks.judge, slots.acks.judge, 'acks');
            const acks = (record.slots.acks ??= { ...slots.acks, acks: new Map() }).acks;
            for (const [chat, status] of slots.acks.acks) {
                const parked = acks.get(chat);
                if (!parked || (0, message_status_util_1.ackStatusTransitionFrom)(status).includes(parked))
                    acks.set(chat, status);
            }
            touched.add(record);
        }
        this.logger.warn('Keeping changes the database refused, to write them once it answers', {
            sessionId,
            messageId: waMessageId,
            slots: (0, message_change_park_1.slotNames)(slots),
            error: error instanceof Error ? error.message : String(error),
            action: 'message_change_parked',
        });
        for (const record of touched) {
            if (engine)
                record.engine = engine;
            record.measure();
        }
        if (records.length)
            this.parkedFor.set(key, records);
        for (const record of touched)
            this.recovery.park(record.key, record);
    }
    restoreChange(key, value) {
        const restored = (0, message_change_park_1.restoredChange)(value);
        if (!restored)
            return undefined;
        const { sessionId, waMessageId, since, slots } = restored;
        const record = new message_change_park_1.ParkedChange(sessionId, waMessageId, undefined, since, this.parkSteps, key);
        Object.assign(record.slots, slots);
        record.restored = true;
        record.measure();
        const message = `${sessionId}:${waMessageId}`;
        this.parkedFor.set(message, [...(this.parkedFor.get(message) ?? []), record]);
        const seq = Number(key.slice(key.lastIndexOf('#') + 1));
        if (Number.isInteger(seq))
            this.parkSeq = Math.max(this.parkSeq, seq);
        this.holdCopies(sessionId, waMessageId);
        return record;
    }
    async claimsAgree(kept, by) {
        if (!kept || !by)
            return true;
        const resolveLid = this.lidMappingStore ? (jid) => this.lidMappingStore.findPhoneForLid(jid) : undefined;
        return (await (0, message_mutation_guard_1.mutationTargetsForeignRowPersisted)(refOfSource(kept), by, resolveLid)) === null;
    }
    boundVariants(records, keptOf, kind) {
        const holding = records.filter(record => keptOf(record) !== false);
        for (const record of holding.slice(0, Math.max(0, holding.length - exports.PARKED_VARIANTS_MAX + 1))) {
            this.logger.error('Too many changes of one message whose claims disagree are kept; the oldest is lost', undefined, {
                sessionId: record.sessionId,
                messageId: record.waMessageId,
                slots: [kind],
                reason: 'conflict',
                action: 'message_change_lost',
            });
            if (kind === 'revoke')
                delete record.slots.revoke;
            else if (kind === 'edit')
                delete record.slots.edit;
            else if (kind === 'acks')
                delete record.slots.acks;
            else
                record.slots.reactions?.clear();
            if (record.empty())
                this.recovery.settle('change', record.key);
            else {
                record.measure();
                this.recovery.remeasure('change', record.key);
            }
        }
    }
    async settleParked(sessionId, waMessageId, landed) {
        const records = this.parkedFor.get(`${sessionId}:${waMessageId}`);
        if (!records?.length)
            return;
        await this.supersedeKept(records, landed);
        this.holdCopies(sessionId, waMessageId);
    }
    async supersedeKept(records, landed) {
        const by = landed.revoke?.judge ?? landed.revoke?.source ?? landed.edit?.judge;
        for (const record of [...records]) {
            const kept = record.slots;
            if ((landed.edit || landed.revoke) && kept.edit && (await this.claimsAgree(kept.edit.judge, by)))
                delete kept.edit;
            for (const [sender, reaction] of kept.reactions ?? []) {
                const landedReaction = landed.reactions?.get(sender);
                if ((landedReaction || landed.revoke) &&
                    (await this.claimsAgree(reaction.judge, landedReaction?.judge ?? by))) {
                    kept.reactions.delete(sender);
                }
            }
            if (record.empty())
                this.recovery.settle('change', record.key);
            else {
                record.measure();
                this.recovery.remeasure('change', record.key);
            }
        }
    }
    holdCopies(sessionId, waMessageId) {
        const key = `${sessionId}:${waMessageId}`;
        const kept = [...(this.parkedFor.get(key) ?? []).map(({ slots }) => slots), ...(this.parking.get(key) ?? [])];
        const held = kept.some(slots => slots.revoke)
            ? 'revoke'
            : kept.some(slots => slots.edit?.body !== undefined)
                ? 'copies'
                : false;
        this.webhookService.holdMessage?.(sessionId, waMessageId, held);
    }
    releaseParked(change, reason) {
        const key = `${change.sessionId}:${change.waMessageId}`;
        const records = this.parkedFor.get(key) ?? [];
        if (records.includes(change))
            records.splice(records.indexOf(change), 1);
        if (!records.length)
            this.parkedFor.delete(key);
        this.holdCopies(change.sessionId, change.waMessageId);
        if (!reason)
            return;
        this.logger.error('A change the database refused could not be kept any longer and is lost', undefined, {
            sessionId: change.sessionId,
            messageId: change.waMessageId,
            slots: (0, message_change_park_1.slotNames)(change.slots),
            reason,
            action: 'message_change_lost',
        });
    }
    onChain(sessionId, waMessageId, work) {
        return new Promise((resolve, reject) => this.enqueueMessageMutation(sessionId, waMessageId, () => work().then(resolve, reject)));
    }
    async parkedOutboxSteps(change) {
        const { sessionId, waMessageId, slots } = change;
        if (slots.revoke && !slots.revoke.outboxSettled) {
            await this.revokeCopies(sessionId, waMessageId, slots.revoke);
            slots.revoke.outboxSettled = true;
        }
        else if (slots.edit?.body !== undefined && slots.edit.judge && !slots.edit.outboxSettled) {
            await this.webhookService.changeMessageCopies?.(sessionId, waMessageId, { kind: 'rewrite', body: slots.edit.body }, this.outboxPredicateFor(slots.edit.judge));
            slots.edit.outboxSettled = true;
        }
    }
    async revokeCopies(sessionId, waMessageId, slot, verdict) {
        const filed = verdict?.moved && verdict.row ? (0, message_row_judgement_1.revokeSourceFor)(verdict.row) : undefined;
        const ours = Boolean(verdict?.exists && !verdict.reason);
        const predicate = slot.source ? this.outboxPredicateFor(slot.source, ours, filed) : undefined;
        await this.webhookService.changeMessageCopies?.(sessionId, waMessageId, { kind: slot.announced ? 'close' : 'redact' }, predicate);
    }
    async runSlots(sessionId, waMessageId, slots, opts) {
        if (slots.revoke) {
            await this.applyRevoke(sessionId, waMessageId, slots.revoke, opts.announce);
            delete slots.revoke;
        }
        if (!opts.owned && (slots.edit || slots.reactions?.size)) {
            this.logger.error('A kept change of a session this node no longer owns is dropped', undefined, {
                sessionId,
                messageId: waMessageId,
                slots: (0, message_change_park_1.slotNames)({ edit: slots.edit, reactions: slots.reactions }),
                reason: 'ownership',
                action: 'message_change_lost',
            });
            delete slots.edit;
            delete slots.reactions;
        }
        if (slots.edit) {
            await this.mutationProjector.writeEdit(sessionId, waMessageId, slots.edit, opts.announce);
            delete slots.edit;
        }
        while (slots.reactions?.size) {
            const [, first] = slots.reactions.entries().next().value;
            const alike = [...slots.reactions].filter(([, r]) => r.judge.chatId === first.judge.chatId && r.own?.rowId === first.own?.rowId);
            const changes = Object.fromEntries(alike.map(([sender, r]) => [sender, r.value]));
            await this.storeReactions(sessionId, waMessageId, changes, first.judge, first.own);
            for (const [sender] of alike)
                slots.reactions.delete(sender);
        }
        if (slots.reactions && !slots.reactions.size)
            delete slots.reactions;
        if (slots.acks) {
            await this.advanceKeptAcks(sessionId, waMessageId, slots.acks);
            delete slots.acks;
        }
    }
    async runOrPark(sessionId, waMessageId, slots, announce, engine) {
        try {
            await this.runSlots(sessionId, waMessageId, slots, { announce, owned: true });
        }
        catch (err) {
            await this.parkChange(sessionId, waMessageId, slots, err, engine);
        }
    }
    touchLastActive(id, engine) {
        const now = Date.now();
        const stamped = this.lastActiveStamped.get(engine);
        if (stamped !== undefined && now >= stamped && now - stamped < exports.LAST_ACTIVE_WRITE_WINDOW_MS)
            return;
        this.lastActiveStamped.set(engine, now);
        const nodeId = this.ownership?.nodeId;
        void this.sessionRepository.update(nodeId ? { id, nodeId } : id, { lastActiveAt: new Date(now) }).catch(() => {
            if (this.lastActiveStamped.get(engine) === now)
                this.lastActiveStamped.delete(engine);
        });
    }
    noteMarkedEdited(sessionId, waMessageId) {
        let marks = this.markedEdited.get(sessionId);
        if (!marks)
            this.markedEdited.set(sessionId, (marks = new Set()));
        marks.add(waMessageId);
        if (marks.size > EDITED_MARKS_KEPT_PER_SESSION)
            marks.delete(marks.values().next().value);
    }
    get holdsInbound() {
        return this.messageRepository.manager?.connection?.options?.type === 'postgres';
    }
    admitInbound(id, engine, a) {
        if (!this.engines.isLive(id, engine))
            return undefined;
        const key = a.status || !a.id ? null : `${id}:${a.id}`;
        let entry = {};
        if (key) {
            entry = this.inboundInFlight.get(key) ?? entry;
            this.inboundInFlight.set(key, entry);
            if (a.fromMe !== undefined)
                entry.ref ??= refOf({ chatId: a.chatId, fromMe: a.fromMe, author: a.author });
        }
        entry.holders = (entry.holders ?? 0) + 1;
        const room = a.needsRoom ? this.room(id) : undefined;
        const source = { kind: 'edit', chatId: a.chatId, fromMe: a.fromMe, author: a.author };
        const separate = entry.ref && (0, message_mutation_guard_1.mutationTargetsForeignRow)(entry.ref, source) !== null;
        const scoped = separate
            ? { ref: a.fromMe === undefined ? undefined : refOf({ chatId: a.chatId, fromMe: a.fromMe, author: a.author }) }
            : entry;
        const t = new InboundTurn(engine, scoped, room, room && (0, inbound_room_1.roomState)());
        let set = this.tickets.get(id);
        if (!set)
            this.tickets.set(id, (set = new Set()));
        set.add(t);
        const finish = () => {
            if (entry.holders)
                entry.holders--;
            if (key && !entry.holders && this.inboundInFlight.get(key) === entry)
                this.inboundInFlight.delete(key);
            set.delete(t);
            if (!set.size && this.tickets.get(id) === set)
                this.tickets.delete(id);
            t.s?.done.resolve();
        };
        if (a.status) {
            void t.outcome.promise.then(finish);
        }
        else {
            const chatKey = `${id}:${a.chatId}`;
            this.chatEmits.enqueue(chatKey, () => {
                t.hookGate.resolve();
                return t.emitted.promise;
            });
            this.chatCommits.enqueue(chatKey, async () => {
                try {
                    const job = await t.outcome.promise;
                    if (job)
                        await job();
                }
                finally {
                    finish();
                }
            });
        }
        if (room && t.s) {
            void room.request(t.s).then(() => {
                if (!this.engines.has(id))
                    this.deleteRoomIfIdle(id);
            });
        }
        if (key && separate && this.lidMappingStore) {
            const pending = this.changeInFlight(id, a.id, source, (needsRow, shared) => {
                if (!this.engines.isLive(id, engine) || t.state === 'dropped')
                    return;
                if (shared && !needsRow) {
                    t.entry = shared;
                    if (shared.revoked)
                        t.giveUp();
                }
            });
            if (pending)
                t.prepareIdentity(pending.then(() => this.waitForInFlightChanges(id, a.id)));
        }
        return t;
    }
    room(id) {
        let room = this.rooms.get(id);
        if (!room)
            this.rooms.set(id, (room = new inbound_room_1.InboundRoom()));
        return room;
    }
    deleteRoomIfIdle(id) {
        if (this.rooms.get(id)?.idle)
            this.rooms.delete(id);
    }
    handleInboundMessage(id, engine, message, ticket) {
        const turn = ticket instanceof InboundTurn ? ticket : undefined;
        try {
            return this.receiveInbound(id, engine, message, turn);
        }
        finally {
            turn?.drop();
        }
    }
    receiveInbound(id, engine, message, turn) {
        if (!this.engines.isLive(id, engine))
            return;
        if (message.isStatusBroadcast) {
            const ingest = this.ingestInboundStatus(id, engine, message);
            turn?.holdUntil(ingest);
            let judged;
            const judge = () => ingest.then(() => this.judgeRepeat(id, message));
            return {
                get settled() {
                    return (judged ??= judge());
                },
            };
        }
        if (this.shouldSkipEphemeralMessage(id, message))
            return;
        this.logger.debug(`Message received from ${message.from}`, {
            sessionId: id,
            messageId: message.id,
            from: message.from,
            action: 'message_received',
        });
        this.touchLastActive(id, engine);
        const messageData = message.type === 'revoked' ? deletedPlaceholder(message) : { ...message };
        delete messageData.originalBody;
        const engineIdentity = engineIdentityOf(message);
        const inFlightKey = `${id}:${message.id}`;
        const inFlight = turn
            ? Object.assign(turn.entry, { ref: turn.entry.ref ?? refOf(messageData) })
            : this.trackInFlight(inFlightKey, messageData);
        const delivery = {
            entry: inFlight,
            body: message.originalBody ?? message.body,
            edited: message.originalBody !== undefined,
        };
        const quoteOwner = {};
        const onFailure = (err) => {
            this.logger.error(`onMessage handler failed for ${id}`, String(err));
            return null;
        };
        const prepared = this.startHookChain(id, engine, turn, messageData, delivery, quoteOwner, messageData => {
            const identity = identityOf(messageData);
            let held = messageData;
            return this.hookManager
                .execute('message:received', messageData, {
                sessionId: id,
                source: 'Engine',
                accept: data => {
                    if (!(0, hook_results_1.isMessagePayload)(data))
                        return false;
                    held = data;
                    if (delivery.entry.quoteOwner === quoteOwner)
                        delivery.entry.quote = quoteOf(data);
                    return true;
                },
            })
                .then(({ data }) => this.prepareInboundMessage(id, this.messageOrLastHeld(id, 'message:received', data, held, identity)));
        }).catch(onFailure);
        const outcome = (0, inbound_room_1.deferred)();
        this.commitInTurn(id, message, turn, async () => {
            try {
                const finalMessage = await prepared;
                if (finalMessage) {
                    outcome.resolve(await this.commitInboundMessage(id, engine, finalMessage, delivery.entry, engineIdentity));
                }
            }
            catch (err) {
                onFailure(err);
            }
            finally {
                outcome.resolve(undefined);
                this.clearQuote(delivery.entry, quoteOwner);
                if (!turn)
                    this.untrackInFlight(inFlightKey, inFlight);
            }
        });
        return { settled: outcome.promise };
    }
    startHookChain(id, engine, turn, messageData, delivery, quoteOwner, run) {
        const checked = async () => {
            let data = messageData;
            if (data.id && data.type !== 'revoked') {
                try {
                    const connection = this.messageRepository.manager?.connection;
                    if (connection && !(await (0, shared_connection_1.awaitNoOpenTransaction)(connection))) {
                        throw new Error('Timed out waiting for the message database transaction');
                    }
                    const row = await this.messageRepository.findOne({
                        where: { sessionId: id, waMessageId: data.id, type: 'revoked' },
                        select: { type: true, chatId: true, direction: true, author: true, engineRef: true, from: true, to: true },
                    });
                    if (row?.type === 'revoked' &&
                        !(await (0, message_row_judgement_1.judgeStoredRow)(row, data.id, claimOf(data), this.lidMappingStore ? jid => this.lidMappingStore.findPhoneForLid(jid) : undefined)).reason) {
                        data = deletedPlaceholder(data);
                    }
                }
                catch (error) {
                    this.logger.warn('Failed to read the stored message before its hooks; keeping the delivery', {
                        sessionId: id,
                        messageId: data.id,
                        error: String(error),
                    });
                }
            }
            if (!this.engines.isLive(id, engine))
                return null;
            let result = null;
            const preparing = this.changeInFlight(id, data.id, claimOf(data), (needsRow, pending) => {
                if (!this.engines.isLive(id, engine))
                    return;
                delivery.entry = pending && !needsRow ? pending : { ref: refOf(data) };
                this.arrive(delivery.entry, delivery);
                const skipHooks = turn && delivery.entry.revoked && messageData.type !== 'revoked';
                if (data.type === 'revoked')
                    this.holdRevoked(id, delivery.entry);
                if (pending && !needsRow) {
                    if (pending.revoked)
                        data = deletedPlaceholder(data);
                    else if (pending.editedBody !== undefined)
                        data.body = pending.editedBody;
                    if (skipHooks) {
                        result = Promise.resolve(data);
                        return;
                    }
                    pending.quote = quoteOf(data);
                    pending.quoteOwner = quoteOwner;
                }
                result = run(data);
            });
            if (preparing)
                await preparing;
            return result;
        };
        if (!turn)
            return checked();
        return turn.hookGate.promise.then(async () => {
            await this.waitForInFlightChanges(id, messageData.id);
            if (!this.engines.isLive(id, engine))
                return null;
            return checked();
        });
    }
    commitInTurn(id, message, turn, job) {
        if (turn)
            turn.emit(job);
        else
            this.chatCommits.enqueue(this.chatCommitKey(id, message), job);
    }
    trackInFlight(key, message) {
        if (!message.id)
            return { ref: refOf(message) };
        const inFlight = this.inboundInFlight.get(key) ?? {
            ref: refOf(message),
        };
        inFlight.holders = (inFlight.holders ?? 0) + 1;
        this.inboundInFlight.set(key, inFlight);
        return inFlight;
    }
    arrive(entry, arrival) {
        entry.body = arrival.body;
        if (arrival.edited || (entry.editedBody !== undefined && entry.editedBody !== entry.body)) {
            entry.edited = true;
        }
    }
    holdEdit(entry, body) {
        const soFar = entry.editedBody ?? entry.body;
        if (soFar !== undefined && body !== soFar)
            entry.edited = true;
        entry.editedBody = body;
    }
    untrackInFlight(key, inFlight) {
        if (inFlight.holders)
            inFlight.holders--;
        if (!inFlight.holders && this.inboundInFlight.get(key) === inFlight)
            this.inboundInFlight.delete(key);
    }
    clearQuote(entry, owner) {
        if (entry.quoteOwner !== owner)
            return;
        delete entry.quote;
        delete entry.quoteOwner;
    }
    chatCommitKey(id, message) {
        return `${id}:${message.chatId}`;
    }
    inFlightInbound(sessionId, waMessageId) {
        const entry = waMessageId ? this.inboundInFlight.get(`${sessionId}:${waMessageId}`) : undefined;
        if (!entry?.quote)
            return undefined;
        return entry.revoked ? { chatId: entry.quote.chatId, body: '' } : entry.quote;
    }
    messageOrLastHeld(id, event, data, held, identity) {
        let result = data;
        if (!(0, hook_results_1.isMessagePayload)(result)) {
            this.logger.warn(`A ${event} hook left a payload that is not a message; keeping the last one the chain held`, {
                sessionId: id,
                messageId: identity.id,
                received: data === null ? 'null' : typeof data,
                action: 'hook_message_discarded',
            });
            result = { ...held };
            delete result.originalBody;
        }
        const chatId = typeof result.chatId === 'string' ? result.chatId : identity.chatId;
        const moved = chatId !== undefined && chatId !== identity.chatId;
        const engine = moved ? { ...identity, kind: (0, wa_id_1.chatKind)(chatId), isGroup: (0, wa_id_1.chatKind)(chatId) === 'group' } : identity;
        const kept = { ...result };
        for (const field of KEPT_FIELDS) {
            const value = result[field];
            if (typeof value === FIELDS_KEPT_FROM_ENGINE[field])
                continue;
            if (engine[field] != null)
                kept[field] = engine[field];
            else if (value != null)
                delete kept[field];
        }
        return kept;
    }
    ingestInboundStatus(id, engine, message) {
        if (message.fromMe)
            return Promise.resolve();
        const status = (0, incoming_status_1.buildIncomingStatus)(message);
        if (!status)
            return Promise.resolve();
        return (this.statusStore
            .ingest(id, status)
            .then(({ row, created }) => {
            if (!this.engines.isLive(id, engine))
                return;
            if (created && row.expiresAt > Date.now())
                this.dispatchStatusReceived(id, row);
        })
            .catch(err => {
            if ((0, recovery_queue_1.isDatabaseUnavailable)(err))
                return this.keepStory(id, status, err);
            this.logger.warn('Status ingest failed', {
                sessionId: id,
                error: err instanceof Error ? err.message : String(err),
            });
        }));
    }
    keepStory(id, status, error) {
        this.logger.warn('Keeping a received status the database refused, to store it once it answers', {
            sessionId: id,
            statusId: status.waStatusId,
            error: error instanceof Error ? error.message : String(error),
            action: 'status_ingest_kept',
        });
        const key = (0, received_row_1.keptInboundKey)(id, status.waStatusId, 'story');
        this.keepInbound(key, id, status.waStatusId, JSON.stringify(status), 'story', status.waStatusId);
    }
    async applyKeptStory(kept) {
        const statusId = kept.targetId ?? kept.messageId;
        if (kept.kind === 'story-removal') {
            const { by } = JSON.parse(kept.raw);
            await this.statusStore.removeRevoked(kept.sessionId, statusId, by);
            return true;
        }
        const { row, created } = await this.statusStore.ingest(kept.sessionId, JSON.parse(kept.raw));
        if (created && row.expiresAt > Date.now())
            this.dispatchStatusReceived(kept.sessionId, row);
        return true;
    }
    removeDeletedStory(id, statusId, actor) {
        const by = actor && { poster: actor.participant };
        const keep = () => {
            const key = (0, received_row_1.keptInboundKey)(id, statusId, 'story-removal');
            this.keepInbound(key, id, statusId, JSON.stringify({ by }), 'story-removal', statusId);
        };
        if (this.recovery.get('receive', (0, received_row_1.keptInboundKey)(id, statusId, 'story')))
            return keep();
        void this.statusStore.removeRevoked(id, statusId, by).catch((err) => {
            if ((0, recovery_queue_1.isDatabaseUnavailable)(err))
                return keep();
            this.logger.warn('Failed to remove a status its poster deleted', {
                sessionId: id,
                statusId,
                error: err instanceof Error ? err.message : String(err),
            });
        });
    }
    shouldSkipEphemeralMessage(id, message) {
        if (!(0, feature_flags_1.resolveFeatureFlags)(this.configService).storeEphemeralMessages &&
            message.ephemeralDuration &&
            message.ephemeralDuration > 0) {
            this.logger.debug('Skipping ephemeral message', {
                sessionId: id,
                messageId: message.id,
                chatId: message.chatId,
                ephemeralDuration: message.ephemeralDuration,
            });
            return true;
        }
        return false;
    }
    async prepareInboundMessage(id, finalMessage) {
        const incoming = finalMessage;
        if ((0, feature_flags_1.resolveFeatureFlags)(this.configService).resolveLidToPhone && incoming.isLidSender && !incoming.fromMe) {
            incoming.senderPhone = await this.lidResolver.resolveSenderPhone(id, incoming.author ?? incoming.from);
        }
        return finalMessage;
    }
    async commitInboundMessage(id, engine, finalMessage, entry, identity) {
        const outcome = await this.persistInboundMessage(id, engine, finalMessage, entry, identity);
        if (outcome === 'repeat')
            return this.judgeRepeat(id, finalMessage, identity);
        if (outcome)
            await this.dispatchInboundMessage(id, finalMessage, outcome, entry);
        return undefined;
    }
    async judgeRepeat(id, message, identity = message) {
        const reason = await this.mutationProjector.foreignRowReason(id, (0, message_row_mapper_1.storableWaMessageId)(message.id) ?? '', asFiled(claimOf(identity), message));
        if (!reason)
            return undefined;
        this.logger.warn('Dropping a message that reuses the id of a different stored message', {
            sessionId: id,
            messageId: message.id,
            reason,
            action: 'message_id_reused',
        });
        return { conflict: true };
    }
    async persistInboundMessage(id, engine, incoming, entry, identity) {
        const metadata = (0, message_row_mapper_1.buildMessageMetadata)(incoming);
        const chatName = incoming.contact?.pushName ?? incoming.contact?.name ?? undefined;
        const dbMessage = this.messageRepository.create({
            sessionId: id,
            waMessageId: (0, message_row_mapper_1.storableWaMessageId)(incoming.id),
            chatId: incoming.chatId,
            chatName,
            author: incoming.author,
            from: incoming.from,
            to: incoming.to,
            body: incoming.body,
            type: incoming.type,
            direction: incoming.fromMe ? message_entity_1.MessageDirection.OUTGOING : message_entity_1.MessageDirection.INCOMING,
            timestamp: incoming.timestamp,
            status: message_entity_1.MessageStatus.SENT,
            metadata,
            engineRef: engineRefFor(refOf(identity), refOf(incoming), endsRewritten(identity, incoming)),
        });
        await this.waitForInFlightChanges(id, incoming.id);
        if (!this.engines.isLive(id, engine))
            return null;
        let insertedCleared = this.applyHeldChanges(dbMessage, entry);
        let prepared;
        let preparedSnapshot;
        let lookupFailed = false;
        if (this.canTransactWithOutbox()) {
            const prep = await this.prepareTransactionalDeliveries(id, engine, 'message.received', incoming, entry, dbMessage, insertedCleared);
            if (prep.stale)
                return null;
            insertedCleared = prep.insertedCleared;
            lookupFailed = prep.failed;
            if (!lookupFailed) {
                prepared = prep.prepared;
                preparedSnapshot = prep.snapshot;
            }
        }
        const deliveries = lookupFailed ? [] : prepared;
        const outcome = await this.insertWithRetry(id, engine, dbMessage, 'incoming', deliveries, async () => {
            await this.waitForInFlightChanges(id, incoming.id);
            insertedCleared = this.applyHeldChanges(dbMessage, entry) || insertedCleared;
        });
        await this.waitForInFlightChanges(id, incoming.id);
        const engineMessage = { ...identity, id: incoming.id };
        const claim = claimOf(identity);
        if (!this.engines.isLive(id, engine)) {
            await this.settleOnRetire(id, 'message.received', incoming, entry, outcome, prepared, identity);
            return null;
        }
        if (outcome.landed === 'yes') {
            this.applyChangesMadeInFlight(id, engineMessage, entry, insertedCleared, undefined, false, dbMessage);
            if (prepared !== undefined && !outcome.rowOnly) {
                return {
                    dbMessage,
                    persisted: true,
                    prepared,
                    openedDeliveries: outcome.openedDeliveries ?? [],
                    preparedCommitted: true,
                    preparedSnapshot,
                };
            }
            return { dbMessage, persisted: true };
        }
        if (outcome.landed === 'stale')
            return null;
        if (outcome.landed === 'failed')
            this.keepReceivedRow(id, dbMessage, 'incoming', outcome.error);
        if (outcome.landed === 'dup' || outcome.landed === 'failed') {
            const firstAttemptDup = outcome.landed === 'dup' && !outcome.retried;
            this.applyChangesMadeInFlight(id, engineMessage, entry, false, claim, firstAttemptDup);
        }
        if (outcome.landed === 'dup' && incoming.type === 'revoked') {
            void this.recordRevoke(id, incoming.id, claim);
        }
        if (outcome.landed === 'dup' && !outcome.retried)
            return 'repeat';
        const retriedDup = outcome.landed === 'dup' && outcome.retried;
        return {
            dbMessage,
            persisted: false,
            ...(retriedDup ? { prepared, preparedSnapshot } : {}),
            retriedDup,
        };
    }
    async settleOnRetire(id, event, message, entry, outcome, prepared, identity) {
        const edited = entry?.editedBody !== undefined || entry?.edited === true;
        if (!entry?.revoked && !edited && !entry?.reactions && !entry?.acks?.size)
            return;
        const claim = claimOf(identity);
        let committed = outcome.landed === 'yes' ? outcome.openedDeliveries : undefined;
        if (!committed && !entry.revoked && edited && prepared?.length && (outcome.landed !== 'dup' || outcome.retried)) {
            const verdict = await this.mutationProjector.storedRowVerdict(id, message.id, claim);
            if (verdict.exists && !verdict.reason)
                committed = prepared;
        }
        const final = this.withChangesMadeInFlight(message, entry);
        if (final && committed?.length && (entry.revoked || edited)) {
            const openNew = outcome.landed === 'yes';
            await this.webhookService.reconcilePreparedDeliveries?.(committed, id, event, final, committed, openNew);
        }
        const engineOf = this.engines.get(id);
        await new Promise(resolve => this.enqueueMessageMutation(id, message.id, async () => {
            try {
                const slots = this.heldSlots(entry, identity, false);
                const verdict = await this.mutationProjector.storedRowVerdict(id, message.id, claim);
                if (!slots || verdict.reason || (!verdict.exists && !verdict.unread))
                    return;
                if (verdict.unread)
                    return this.parkChange(id, message.id, slots, (0, message_mutation_projector_1.unreadRowError)(verdict), engineOf);
                await this.runOrPark(id, message.id, slots, false, engineOf);
            }
            finally {
                resolve();
            }
        }));
    }
    dispatchMessage(id, event, data, engineRef) {
        void (engineRef
            ? this.webhookService.dispatch(id, event, data, { engineRef })
            : this.webhookService.dispatch(id, event, data));
    }
    ownCopiesPredicate(message, engineRef) {
        const filed = (0, message_row_judgement_1.revokeSourceFor)(refOf(message));
        return engineRef
            ? this.outboxPredicateFor((0, message_row_judgement_1.revokeSourceFor)(engineRef), false, filed)
            : this.outboxPredicateFor(filed);
    }
    outboxPredicateFor(source, allowUnverifiedFallback = false, filed) {
        const resolveLid = this.lidMappingStore ? (jid) => this.lidMappingStore.findPhoneForLid(jid) : undefined;
        return (0, message_row_judgement_1.outboxPayloadPredicate)(source, resolveLid, allowUnverifiedFallback, filed);
    }
    canTransactWithOutbox() {
        const connection = this.messageRepository.manager?.connection;
        return (typeof connection?.transaction === 'function' &&
            typeof this.webhookService.prepareDeliveries === 'function' &&
            typeof this.webhookService.openPreparedDeliveries === 'function' &&
            typeof this.webhookService.reconcilePreparedDeliveries === 'function' &&
            typeof this.webhookService.dispatchPreparedDeliveries === 'function');
    }
    async prepareTransactionalDeliveries(id, engine, event, message, entry, dbMessage, insertedCleared) {
        const prepareStrict = async (payload) => {
            const label = `Failed to load webhooks before persisting ${event} for message ${message.id}`;
            try {
                const deliveries = await this.webhookService.prepareDeliveries(id, event, payload, {
                    throwOnLookupError: true,
                    engineRef: dbMessage.engineRef ?? null,
                });
                return { deliveries, stale: false, failed: false };
            }
            catch (err) {
                if (!(0, db_errors_1.isTransientDbError)(err)) {
                    this.logger.error(label, String(err));
                    return { deliveries: [], stale: false, failed: true };
                }
                this.logger.warn(`${label}, retrying once`, { sessionId: id, error: String(err) });
            }
            await new Promise(resolve => setTimeout(resolve, exports.PERSIST_RETRY_DELAY_MS));
            if (!this.engines.isLive(id, engine)) {
                return { deliveries: [], stale: true, failed: false };
            }
            try {
                const deliveries = await this.webhookService.prepareDeliveries(id, event, payload, {
                    throwOnLookupError: true,
                    engineRef: dbMessage.engineRef ?? null,
                });
                return { deliveries, stale: false, failed: false };
            }
            catch (err) {
                this.logger.error(label, String(err));
                return { deliveries: [], stale: false, failed: true };
            }
        };
        const snapBefore = snapshotInFlight(entry);
        const preAnnounced = this.withChangesMadeInFlight(message, entry);
        if (!preAnnounced) {
            return { prepared: [], snapshot: snapBefore, insertedCleared, stale: false, failed: false };
        }
        const first = await prepareStrict(preAnnounced);
        if (first.stale) {
            return { prepared: [], snapshot: snapBefore, insertedCleared, stale: true, failed: false };
        }
        let prepared = first.deliveries;
        let snapshot = snapBefore;
        await this.waitForInFlightChanges(id, message.id);
        if (!this.engines.isLive(id, engine)) {
            return { prepared: [], snapshot, insertedCleared, stale: true, failed: false };
        }
        insertedCleared = this.applyHeldChanges(dbMessage, entry) || insertedCleared;
        if (first.failed)
            return { prepared: [], snapshot, insertedCleared, stale: false, failed: true };
        const snapAfter = snapshotInFlight(entry);
        if (!sameInFlightSnapshot(snapBefore, snapAfter)) {
            snapshot = snapAfter;
            const afterPrepare = this.withChangesMadeInFlight(message, entry);
            if (!afterPrepare) {
                return { prepared: [], snapshot, insertedCleared, stale: false, failed: false };
            }
            const second = await prepareStrict(afterPrepare);
            if (second.stale) {
                return { prepared: [], snapshot, insertedCleared, stale: true, failed: false };
            }
            prepared = second.deliveries;
            await this.waitForInFlightChanges(id, message.id);
            if (!this.engines.isLive(id, engine)) {
                return { prepared: [], snapshot, insertedCleared, stale: true, failed: false };
            }
            insertedCleared = this.applyHeldChanges(dbMessage, entry) || insertedCleared;
            if (second.failed)
                return { prepared: [], snapshot, insertedCleared, stale: false, failed: true };
            const finalSnap = snapshotInFlight(entry);
            if (!this.withChangesMadeInFlight(message, entry)) {
                return { prepared: [], snapshot: finalSnap, insertedCleared, stale: false, failed: false };
            }
        }
        return { prepared, snapshot, insertedCleared, stale: false, failed: false };
    }
    async insertMessageOrIgnore(manager, dbMessage) {
        const supportsReturning = manager.connection?.driver?.isReturningSqlSupported?.('insert') === true;
        if (supportsReturning) {
            const result = await manager
                .createQueryBuilder()
                .insert()
                .into(message_entity_1.Message)
                .values({ ...dbMessage })
                .orIgnore()
                .returning(['id', 'createdAt'])
                .updateEntity(false)
                .execute();
            const row = Array.isArray(result.raw)
                ? result.raw[0]
                : undefined;
            return row ?? null;
        }
        const candidateId = dbMessage.id ?? (0, node_crypto_1.randomUUID)();
        if (dbMessage.id && (await manager.existsBy(message_entity_1.Message, { id: candidateId })))
            return null;
        await manager
            .createQueryBuilder()
            .insert()
            .into(message_entity_1.Message)
            .values({ ...dbMessage, id: candidateId })
            .orIgnore()
            .updateEntity(false)
            .execute();
        const row = await manager.findOne(message_entity_1.Message, {
            where: { id: candidateId },
            select: { id: true, createdAt: true },
        });
        if (!row)
            return null;
        return { id: row.id, createdAt: row.createdAt };
    }
    applyHeldChanges(dbMessage, entry) {
        if (dbMessage.type === 'revoked') {
            Object.assign(dbMessage, message_row_mapper_1.REVOKED_ROW_PATCH);
            return true;
        }
        if (entry?.revoked)
            Object.assign(dbMessage, message_row_mapper_1.REVOKED_ROW_PATCH);
        else {
            if (entry?.editedBody !== undefined)
                dbMessage.body = entry.editedBody;
            if (entry?.edited)
                dbMessage.metadata = { ...dbMessage.metadata, edited: true };
        }
        return entry?.revoked === true;
    }
    async insertWithRetry(id, engine, dbMessage, direction, prepared, takeHeldChanges) {
        const label = `Failed to save ${direction} message ${dbMessage.waMessageId} to database`;
        if (!dbMessage.waMessageId)
            dbMessage.id ??= (0, node_crypto_1.randomUUID)();
        let transacted = false;
        const insert = async (retried, deliveries = prepared) => {
            transacted = false;
            const connection = this.messageRepository.manager?.connection;
            const writes = (0, session_write_scope_1.captureSessionWrites)(connection ?? this.messageRepository, id);
            if (deliveries !== undefined && connection) {
                let insertedMeta = null;
                let openedDeliveries = [];
                await writes
                    .write(async () => {
                    if (!(await (0, shared_connection_1.awaitNoOpenTransaction)(connection))) {
                        throw new Error('Timed out waiting for the message database transaction');
                    }
                    if (deliveries.length > 0) {
                        transacted = true;
                        await connection.transaction(async (manager) => {
                            insertedMeta = await this.insertMessageOrIgnore(manager, dbMessage);
                            if (!insertedMeta)
                                return;
                            openedDeliveries = (await this.webhookService.openPreparedDeliveries(deliveries, manager)) ?? [];
                        });
                    }
                    else {
                        insertedMeta = await this.insertMessageOrIgnore(this.messageRepository.manager, dbMessage);
                    }
                })
                    .finally(() => writes.close());
                if (!insertedMeta)
                    return { landed: 'dup', retried };
                Object.assign(dbMessage, insertedMeta);
                return { landed: 'yes', openedDeliveries };
            }
            const result = await writes
                .write(() => this.messageRepository.insert(dbMessage))
                .finally(() => writes.close());
            Object.assign(dbMessage, result.identifiers[0] ?? {}, result.generatedMaps?.[0] ?? {});
            return { landed: 'yes' };
        };
        const failed = async (err) => {
            if (!transacted) {
                this.logger.error(label, String(err));
                return { landed: 'failed', error: err };
            }
            await takeHeldChanges?.();
            if (!this.engines.isLive(id, engine))
                return { landed: 'stale' };
            this.logger.warn(`${label} with its webhook outbox rows, storing it alone`, {
                sessionId: id,
                error: String(err),
            });
            try {
                const alone = await insert(true, []);
                return alone.landed === 'yes' ? { landed: 'yes', rowOnly: true } : alone;
            }
            catch (aloneErr) {
                this.logger.error(label, String(aloneErr));
                return { landed: 'failed', error: aloneErr };
            }
        };
        try {
            return await insert(false);
        }
        catch (err) {
            if ((0, db_errors_1.isUniqueViolation)(err))
                return { landed: 'dup', retried: false };
            if (!(0, db_errors_1.isTransientDbError)(err))
                return failed(err);
            this.logger.warn(`${label}, retrying once`, { sessionId: id, error: String(err) });
        }
        await new Promise(resolve => setTimeout(resolve, exports.PERSIST_RETRY_DELAY_MS));
        await takeHeldChanges?.();
        if (!this.engines.isLive(id, engine))
            return { landed: 'stale' };
        try {
            return await insert(true);
        }
        catch (err) {
            if ((0, db_errors_1.isUniqueViolation)(err))
                return { landed: 'dup', retried: true };
            return failed(err);
        }
    }
    applyChangesMadeInFlight(id, message, pending, insertedCleared = false, lostInsert, unrevokedOnly = false, inserted) {
        const waMessageId = message.id;
        const own = lostInsert ? undefined : { rowId: inserted?.id };
        const slots = this.heldSlots(pending, message, !insertedCleared, unrevokedOnly, own);
        if (!slots)
            return;
        const engine = this.engines.get(id);
        this.enqueueMessageMutation(id, waMessageId, async () => {
            if (lostInsert) {
                const verdict = await this.mutationProjector.storedRowVerdict(id, waMessageId, lostInsert);
                if (verdict.reason) {
                    this.logger.warn('Not applying the changes of a message to the stored message that holds its id', {
                        sessionId: id,
                        messageId: waMessageId,
                        reason: verdict.reason,
                    });
                    return;
                }
                if (verdict.unread)
                    return this.parkChange(id, waMessageId, slots, (0, message_mutation_projector_1.unreadRowError)(verdict), engine);
                if (!verdict.exists)
                    return;
            }
            await this.runOrPark(id, waMessageId, slots, true, engine);
        });
    }
    heldSlots(pending, message, notify, unrevokedOnly = false, own) {
        const claim = claimOf(message);
        const slots = {};
        if (pending.revoked) {
            slots.revoke = {
                source: (0, message_row_judgement_1.revokeSourceFor)(refOf(message)),
                judge: claim,
                own,
                announced: pending.revokeAnnounced === true,
                notify,
                unrevokedOnly,
            };
        }
        else {
            if (pending.editedBody !== undefined || pending.edited) {
                slots.edit = {
                    body: pending.editedBody,
                    judge: claim,
                    own,
                    mark: pending.edited ? 'always' : 'never',
                    announceText: notify,
                };
            }
            if (pending.reactions) {
                const judge = { kind: 'reaction', chatId: message.chatId };
                slots.reactions = new Map(Object.entries(pending.reactions).map(([sender, value]) => [sender, { value, judge, own }]));
            }
        }
        if (pending.acks?.size)
            slots.acks = { judge: claim, own, ref: pending.ref, acks: new Map(pending.acks) };
        return (0, message_change_park_1.slotNames)(slots).length ? slots : undefined;
    }
    async advanceKeptAcks(sessionId, waMessageId, slot) {
        const verdict = slot.own
            ? (0, message_mutation_projector_1.ownRowVerdict)(slot.own)
            : await this.mutationProjector.storedRowVerdict(sessionId, waMessageId, slot.judge);
        if (verdict.unread)
            throw (0, message_mutation_projector_1.unreadRowError)(verdict);
        if (!verdict.exists || verdict.reason)
            return;
        const status = await this.furthestParkedAck(slot.ref ?? verdict.row, slot.acks);
        if (status) {
            await this.advanceAck(sessionId, waMessageId, status, verdict.rowId ? { id: verdict.rowId } : undefined);
        }
    }
    async furthestParkedAck(ref, acks) {
        const resolveLid = this.lidMappingStore ? (jid) => this.lidMappingStore.findPhoneForLid(jid) : undefined;
        let furthest;
        for (const [chat, status] of acks) {
            if (chat && ref && (await (0, message_mutation_guard_1.receiptTargetsForeignRowPersisted)(ref, chat, resolveLid)))
                continue;
            if (!furthest || (0, message_status_util_1.ackStatusTransitionFrom)(status).includes(furthest))
                furthest = status;
        }
        return furthest;
    }
    async replaceForwardPlaceholder(id, echoRow, source, entry) {
        const { waMessageId, type, metadata } = echoRow;
        const echo = { waMessageId, type, body: entry.editedBody ?? echoRow.body, metadata };
        if (!waMessageId || type === 'revoked')
            return;
        try {
            await this.replaceForwardPlaceholderOnce(id, echo, source);
        }
        catch (err) {
            if ((0, recovery_queue_1.isDatabaseUnavailable)(err)) {
                const key = (0, received_row_1.keptInboundKey)(id, waMessageId, 'forward');
                return this.keepInbound(key, id, waMessageId, JSON.stringify({ echo, source }), 'forward', waMessageId);
            }
            this.logger.error(`Failed to replace the forward placeholder of ${waMessageId}`, String(err));
        }
    }
    async replaceForwardPlaceholderOnce(id, echo, source) {
        const { waMessageId, type, body, metadata } = echo;
        const placeholder = await this.messageRepository.findOne({
            where: { sessionId: id, waMessageId, type: 'forward' },
            select: { id: true },
        });
        if (!placeholder)
            return;
        const reason = await this.mutationProjector.foreignRowReason(id, waMessageId, source);
        if (reason) {
            this.logger.warn('Not replacing the forward placeholder with a message that is not the one it holds', {
                sessionId: id,
                messageId: waMessageId,
                reason,
            });
            return;
        }
        if (metadata) {
            await (0, message_metadata_1.updateMessageMetadata)(this.messageRepository, { id: placeholder.id }, current => (0, message_metadata_1.mergeSentMetadata)(current, metadata));
        }
        const replaced = await this.messageRepository.update({ id: placeholder.id, type: 'forward' }, { type, body });
        if (replaced?.affected)
            await this.announceChangedRow(id, waMessageId);
    }
    async announceChangedRow(sessionId, waMessageId) {
        try {
            const row = await this.messageRepository.findOne({ where: { sessionId, waMessageId } });
            if (!row)
                return;
            void this.hookManager
                .execute('message:persisted', { sessionId, message: row }, { sessionId, source: 'SessionService' })
                .catch(() => undefined);
        }
        catch (err) {
            this.logger.warn('Failed to read an edited message for message:persisted', {
                sessionId,
                messageId: waMessageId,
                error: String(err),
            });
        }
    }
    async storeReactions(sessionId, waMessageId, changes, judge, own) {
        if (own)
            await this.mutationProjector.writeJudgedReactions(sessionId, waMessageId, changes, judge, (0, message_mutation_projector_1.ownRowVerdict)(own));
        else
            await this.mutationProjector.writeReactions(sessionId, waMessageId, changes, judge);
    }
    recordRevoke(sessionId, waMessageId, source, announced = false) {
        let stored;
        const pending = this.changeInFlight(sessionId, waMessageId, source, (needsRow, entry) => {
            if (entry && !needsRow) {
                this.holdRevoked(sessionId, entry);
                if (announced)
                    entry.revokeAnnounced = true;
            }
            stored = new Promise(resolve => this.enqueueMessageMutation(sessionId, waMessageId, () => this.revokeRow(sessionId, waMessageId, true, source, announced).finally(resolve)));
        });
        return Promise.resolve(pending).then(() => stored);
    }
    holdRevoked(sessionId, entry) {
        entry.revoked = true;
        for (const t of this.tickets.get(sessionId) ?? [])
            if (t.entry === entry)
                t.giveUp();
    }
    async revokeRow(sessionId, waMessageId, notify = true, source, announced = false) {
        if (!waMessageId)
            return;
        const slot = { source, announced, notify };
        try {
            await this.applyRevoke(sessionId, waMessageId, slot, true);
            await this.settleParked(sessionId, waMessageId, { revoke: slot });
        }
        catch (err) {
            await this.parkChange(sessionId, waMessageId, { revoke: slot }, err);
        }
    }
    async applyRevoke(sessionId, waMessageId, slot, announce) {
        const judgeBy = slot.judge ?? slot.source;
        const keptSinceCopies = slot.outboxSettled === true;
        const judge = async () => {
            const judged = judgeBy && (await this.mutationProjector.storedRowVerdict(sessionId, waMessageId, judgeBy));
            if (judged?.reason) {
                this.logger.warn('Dropping a revoke aimed at a message of another chat or sender', {
                    sessionId,
                    messageId: waMessageId,
                    reason: judged.reason,
                });
            }
            return judged;
        };
        let verdict = slot.own
            ? (0, message_mutation_projector_1.ownRowVerdict)(slot.own)
            : judgeBy
                ? await judge()
                : this.rowPending(sessionId, waMessageId)
                    ? { exists: false, reason: null, unread: true, error: new Error('The row of the message is not written yet') }
                    : undefined;
        if (verdict?.reason)
            return;
        if (verdict?.unread) {
            if (!slot.outboxSettled) {
                await this.revokeCopies(sessionId, waMessageId, slot);
                slot.outboxSettled = true;
            }
            throw (0, message_mutation_projector_1.unreadRowError)(verdict);
        }
        if (!slot.outboxSettled || verdict?.moved) {
            await this.revokeCopies(sessionId, waMessageId, slot, verdict);
            slot.outboxSettled = true;
        }
        if (verdict && !verdict.exists) {
            verdict = await judge();
            if (verdict?.reason)
                return;
            if (verdict?.unread)
                throw (0, message_mutation_projector_1.unreadRowError)(verdict);
        }
        let target = (judgeBy || slot.own) && verdict
            ? await this.mutationProjector.writeTarget(sessionId, waMessageId, judgeBy, verdict)
            : { sessionId, waMessageId };
        if (!target)
            return;
        const clear = (where) => this.messageRepository.update(slot.unrevokedOnly ? { ...where, type: (0, typeorm_2.Not)('revoked') } : where, message_row_mapper_1.REVOKED_ROW_PATCH);
        let result = await clear(target);
        if (!result?.affected && judgeBy && verdict && !verdict.exists) {
            const stored = await judge();
            if (stored?.unread)
                throw (0, message_mutation_projector_1.unreadRowError)(stored);
            if (stored?.rowId && !stored.reason) {
                target = { id: stored.rowId };
                result = await clear(target);
            }
        }
        if (keptSinceCopies)
            await this.revokeCopies(sessionId, waMessageId, slot, verdict);
        this.markedEdited.get(sessionId)?.delete(waMessageId);
        if (!result?.affected || !slot.notify || !announce)
            return;
        const row = await this.messageRepository.findOne({ where: target }).catch(() => null);
        if (!row)
            return;
        void this.hookManager
            .execute('message:persisted', { sessionId, message: row }, { sessionId, source: 'SessionService' })
            .catch(() => undefined);
    }
    async dispatchInboundMessage(id, finalMessage, outcome, entry) {
        const { dbMessage, persisted, prepared, openedDeliveries, preparedCommitted, preparedSnapshot, retriedDup } = outcome;
        if (persisted) {
            void this.hookManager
                .execute('message:persisted', { sessionId: id, message: persistedRow(dbMessage) }, { sessionId: id, source: 'SessionService' })
                .catch(() => undefined);
            void this.chatMediaArchive?.archive(dbMessage).catch(() => undefined);
        }
        const engineRef = dbMessage.engineRef ?? null;
        const announced = this.withChangesMadeInFlight(finalMessage, entry);
        const currentSnap = snapshotInFlight(entry);
        if (!announced) {
            if (preparedCommitted && openedDeliveries?.length) {
                await this.webhookService.cancelPreparedDeliveries?.(openedDeliveries);
            }
            else if (retriedDup) {
                await this.webhookService.closePendingDeliveriesForMessage?.(id, finalMessage.id, this.ownCopiesPredicate(finalMessage, engineRef));
            }
            return;
        }
        if (preparedCommitted) {
            if (preparedSnapshot && sameInFlightSnapshot(preparedSnapshot, currentSnap)) {
                if (prepared && prepared.length > 0)
                    void this.webhookService.dispatchPreparedDeliveries(prepared);
            }
            else {
                const reconciled = await this.webhookService.reconcilePreparedDeliveries(prepared ?? [], id, 'message.received', announced, openedDeliveries, undefined, engineRef);
                if (reconciled.length > 0)
                    void this.webhookService.dispatchPreparedDeliveries(reconciled);
            }
        }
        else if (retriedDup && prepared !== undefined) {
            if (preparedSnapshot && sameInFlightSnapshot(preparedSnapshot, currentSnap)) {
                if (prepared.length > 0) {
                    await this.webhookService.openPreparedDeliveries(prepared);
                    void this.webhookService.dispatchPreparedDeliveries(prepared);
                }
            }
            else {
                const reconciled = await this.webhookService.reconcilePreparedDeliveries(prepared, id, 'message.received', announced, undefined, undefined, engineRef);
                if (reconciled.length > 0)
                    void this.webhookService.dispatchPreparedDeliveries(reconciled);
            }
        }
        else {
            this.dispatchMessage(id, 'message.received', announced, engineRef);
        }
        void this.automationRules?.evaluateInbound(id, announced).catch(() => undefined);
        this.eventsGateway.emitMessage(id, announced);
    }
    withChangesMadeInFlight(message, pending, rowMarked = false) {
        if (pending?.revokeAnnounced)
            return null;
        if (pending?.revoked || message.type === 'revoked')
            return deletedPlaceholder(message);
        const edited = rowMarked || pending?.edited;
        if (pending?.editedBody === undefined)
            return edited ? { ...message, edited: true } : message;
        return { ...message, body: pending.editedBody, ...(edited ? { edited: true } : {}) };
    }
    handleOwnSendEcho(id, engine, message, ticket) {
        const turn = ticket instanceof InboundTurn ? ticket : undefined;
        try {
            this.receiveOwnSendEcho(id, engine, message, turn);
        }
        finally {
            turn?.drop();
        }
    }
    receiveOwnSendEcho(id, engine, message, turn) {
        if (!this.engines.isLive(id, engine))
            return;
        if (!message.fromMe) {
            return;
        }
        if (message.isStatusBroadcast) {
            return;
        }
        this.logger.debug(`Message sent to ${message.to}`, {
            sessionId: id,
            messageId: message.id,
            to: message.to,
            action: 'message_sent',
        });
        this.touchLastActive(id, engine);
        const messageData = message.type === 'revoked' ? deletedPlaceholder(message) : { ...message };
        delete messageData.originalBody;
        const engineIdentity = engineIdentityOf(message);
        const onFailure = (err) => {
            this.logger.error(`onMessageCreate handler failed for ${id}`, String(err));
            return null;
        };
        const inFlightKey = `${id}:${message.id}`;
        const inFlight = turn
            ? Object.assign(turn.entry, { ref: turn.entry.ref ?? refOf(messageData) })
            : this.trackInFlight(inFlightKey, messageData);
        const delivery = {
            entry: inFlight,
            body: message.originalBody ?? message.body,
            edited: message.originalBody !== undefined,
        };
        const quoteOwner = {};
        const prepared = this.startHookChain(id, engine, turn, messageData, delivery, quoteOwner, async (messageData) => {
            await this.hookManager?.waitForPendingEchoOriginSends?.(id);
            if (messageData.id && this.hookManager?.consumeEchoOrigin?.(id, messageData.id)) {
                this.logger.warn(`Hook re-entrancy blocked: message:sent echo suppressed for ${messageData.id} (session: ${id})`);
                return messageData;
            }
            const identity = identityOf(messageData);
            let held = messageData;
            const { data } = await this.hookManager.execute('message:sent', messageData, {
                sessionId: id,
                source: 'Engine',
                accept: data => {
                    if (!(0, hook_results_1.isMessagePayload)(data))
                        return false;
                    held = data;
                    if (delivery.entry.quoteOwner === quoteOwner)
                        delivery.entry.quote = quoteOf(data);
                    return true;
                },
            });
            return this.messageOrLastHeld(id, 'message:sent', data, held, identity);
        }).catch(onFailure);
        this.commitInTurn(id, message, turn, async () => {
            try {
                const finalMessage = await prepared;
                if (finalMessage)
                    await this.commitOwnSendEcho(id, engine, finalMessage, delivery.entry, engineIdentity);
            }
            catch (err) {
                onFailure(err);
            }
            finally {
                this.clearQuote(delivery.entry, quoteOwner);
                if (!turn)
                    this.untrackInFlight(inFlightKey, inFlight);
            }
        });
    }
    async commitOwnSendEcho(id, engine, finalMessage, entry, identity) {
        await this.waitForInFlightChanges(id, finalMessage.id);
        if (!this.engines.isLive(id, engine))
            return;
        const outgoing = finalMessage;
        const metadata = (0, message_row_mapper_1.buildMessageMetadata)(outgoing, true);
        const mayPersist = (0, feature_flags_1.resolveFeatureFlags)(this.configService).storeEphemeralMessages ||
            !(outgoing.ephemeralDuration && outgoing.ephemeralDuration > 0);
        const engineRef = engineRefFor({ chatId: identity.chatId, direction: message_entity_1.MessageDirection.OUTGOING }, { chatId: outgoing.chatId, direction: message_entity_1.MessageDirection.OUTGOING }, endsRewritten(identity, outgoing));
        let rowMarked = false;
        let prepared;
        let openedDeliveries;
        let preparedSnapshot;
        let preparedCommitted = false;
        let dupPrepared = false;
        let retriedDup = false;
        if (mayPersist) {
            const dbMessage = this.messageRepository.create({
                sessionId: id,
                waMessageId: (0, message_row_mapper_1.storableWaMessageId)(outgoing.id),
                chatId: outgoing.chatId,
                from: outgoing.from,
                to: outgoing.to,
                body: outgoing.body,
                type: outgoing.type,
                direction: message_entity_1.MessageDirection.OUTGOING,
                timestamp: outgoing.timestamp,
                status: message_entity_1.MessageStatus.SENT,
                metadata,
                engineRef,
            });
            if (!this.engines.isLive(id, engine))
                return;
            let insertedCleared = this.applyHeldChanges(dbMessage, entry);
            let lookupFailed = false;
            if (this.canTransactWithOutbox()) {
                const prep = await this.prepareTransactionalDeliveries(id, engine, 'message.sent', outgoing, entry, dbMessage, insertedCleared);
                if (prep.stale)
                    return;
                insertedCleared = prep.insertedCleared;
                lookupFailed = prep.failed;
                if (!lookupFailed) {
                    prepared = prep.prepared;
                    preparedSnapshot = prep.snapshot;
                }
            }
            const deliveries = lookupFailed ? [] : prepared;
            const outcome = await this.insertWithRetry(id, engine, dbMessage, 'outgoing', deliveries, async () => {
                await this.waitForInFlightChanges(id, outgoing.id);
                insertedCleared = this.applyHeldChanges(dbMessage, entry) || insertedCleared;
            });
            await this.waitForInFlightChanges(id, outgoing.id);
            const engineMessage = { ...identity, id: outgoing.id };
            const claim = claimOf(identity);
            if (!this.engines.isLive(id, engine)) {
                await this.settleOnRetire(id, 'message.sent', outgoing, entry, outcome, prepared, identity);
                return;
            }
            if (outcome.landed === 'stale')
                return;
            if (outcome.landed === 'dup') {
                retriedDup = outcome.retried;
                dupPrepared = prepared !== undefined;
                this.applyChangesMadeInFlight(id, engineMessage, entry, false, claim);
                if (outgoing.type === 'revoked')
                    void this.recordRevoke(id, outgoing.id, claim);
                rowMarked = await new Promise(resolve => this.enqueueMessageMutation(id, outgoing.id, async () => {
                    await this.replaceForwardPlaceholder(id, dbMessage, claim, entry);
                    const marked = this.markedEdited.get(id)?.has(outgoing.id) === true;
                    const foreign = marked && (await this.mutationProjector.foreignRowReason(id, outgoing.id, claim));
                    resolve(marked && !foreign);
                }));
            }
            if (outcome.landed === 'yes') {
                if (prepared !== undefined && !outcome.rowOnly) {
                    openedDeliveries = outcome.openedDeliveries ?? [];
                    preparedCommitted = true;
                }
                this.markedEdited.get(id)?.delete(outgoing.id);
                this.applyChangesMadeInFlight(id, engineMessage, entry, insertedCleared, undefined, false, dbMessage);
                void this.hookManager
                    .execute('message:persisted', { sessionId: id, message: persistedRow(dbMessage) }, { sessionId: id, source: 'SessionService' })
                    .catch(() => undefined);
                if (this.configService?.get('chatMedia.archiveOutbound', false) === true) {
                    void this.chatMediaArchive?.archive(dbMessage).catch(() => undefined);
                }
            }
            if (outcome.landed === 'failed') {
                this.keepReceivedRow(id, dbMessage, 'outgoing', outcome.error);
                this.applyChangesMadeInFlight(id, engineMessage, entry, false, claim);
            }
        }
        if (!this.engines.isLive(id, engine)) {
            if (preparedCommitted && openedDeliveries?.length) {
                if (entry?.revokeAnnounced) {
                    await this.webhookService.cancelPreparedDeliveries?.(openedDeliveries);
                }
                else if (entry?.revoked) {
                    await this.webhookService.reconcilePreparedDeliveries?.(openedDeliveries, id, 'message.sent', deletedPlaceholder(outgoing), openedDeliveries, undefined, engineRef);
                }
            }
            else if (retriedDup) {
                const predicate = this.ownCopiesPredicate(finalMessage, engineRef);
                if (entry?.revokeAnnounced) {
                    await this.webhookService.closePendingDeliveriesForMessage?.(id, finalMessage.id, predicate);
                }
                else if (entry?.revoked) {
                    await this.webhookService.redactPendingDeliveriesForMessage?.(id, finalMessage.id, predicate);
                }
            }
            return;
        }
        const sent = this.withChangesMadeInFlight(finalMessage, entry, rowMarked);
        const currentSnap = snapshotInFlight(entry, rowMarked);
        if (!sent) {
            if (preparedCommitted && openedDeliveries?.length) {
                await this.webhookService.cancelPreparedDeliveries?.(openedDeliveries);
            }
            else if (retriedDup) {
                await this.webhookService.closePendingDeliveriesForMessage?.(id, finalMessage.id, this.ownCopiesPredicate(finalMessage, engineRef));
            }
            return;
        }
        if (preparedCommitted) {
            if (preparedSnapshot && sameInFlightSnapshot(preparedSnapshot, currentSnap)) {
                if (prepared && prepared.length > 0)
                    void this.webhookService.dispatchPreparedDeliveries(prepared);
            }
            else {
                const reconciled = await this.webhookService.reconcilePreparedDeliveries(prepared ?? [], id, 'message.sent', sent, openedDeliveries, undefined, engineRef);
                if (reconciled.length > 0)
                    void this.webhookService.dispatchPreparedDeliveries(reconciled);
            }
        }
        else if (dupPrepared && prepared !== undefined) {
            if (preparedSnapshot && sameInFlightSnapshot(preparedSnapshot, currentSnap)) {
                if (prepared.length > 0) {
                    await this.webhookService.openPreparedDeliveries(prepared);
                    void this.webhookService.dispatchPreparedDeliveries(prepared);
                }
            }
            else if (retriedDup) {
                const reconciled = await this.webhookService.reconcilePreparedDeliveries(prepared, id, 'message.sent', sent, undefined, undefined, engineRef);
                if (reconciled.length > 0)
                    void this.webhookService.dispatchPreparedDeliveries(reconciled);
            }
            else {
                this.dispatchMessage(id, 'message.sent', sent, engineRef);
            }
        }
        else {
            this.dispatchMessage(id, 'message.sent', sent, engineRef);
        }
        this.eventsGateway.emitMessageSent(id, sent);
    }
    handleMessageAck(id, engine, messageId, status, chatId) {
        if (!this.engines.isLive(id, engine))
            return;
        this.logger.debug(`Message ack: ${messageId} -> ${status}`, {
            sessionId: id,
            messageId,
            status,
            action: 'message_ack',
        });
        const messageStatus = (0, message_status_util_1.deliveryStatusToMessageStatus)(status);
        const inFlight = this.inboundInFlight.get(`${id}:${messageId}`);
        const receiptChat = chatId && !messageId.includes('@') ? chatId : undefined;
        if (receiptChat && inFlight?.ref && (0, message_mutation_guard_1.receiptTargetsForeignRow)(inFlight.ref, receiptChat)) {
            this.logForeignReceipt(id, messageId, receiptChat);
            return;
        }
        if (messageStatus && inFlight) {
            const acks = (inFlight.acks ??= new Map());
            const chat = receiptChat ?? '';
            const parked = acks.get(chat);
            if (!parked || (0, message_status_util_1.ackStatusTransitionFrom)(messageStatus).includes(parked))
                acks.set(chat, messageStatus);
        }
        const logNoop = () => this.logger.debug(`Message ack ${messageId}: no status row advanced to ${messageStatus} (${status})`, {
            sessionId: id,
            messageId,
            status,
            action: 'message_ack_noop',
        });
        const keepAck = (error) => {
            if (!messageStatus)
                return undefined;
            const chat = receiptChat ?? '';
            const acks = { judge: { kind: 'reaction', chatId: '' }, acks: new Map([[chat, messageStatus]]) };
            return this.parkChange(id, messageId, { acks }, error);
        };
        const onAckError = (err) => (0, recovery_queue_1.isDatabaseUnavailable)(err)
            ? keepAck(err)
            : this.logger.error(`Failed to advance ack for ${messageId}`, String(err));
        const keepForSend = () => this.rowPending(id, messageId) ? keepAck(new Error('The row of the send is not written yet')) : undefined;
        const advance = (first, retry = first) => first()
            .then(affected => {
            if (affected > 0)
                return;
            const kept = keepForSend();
            if (kept)
                return kept;
            const timer = setTimeout(() => {
                void retry()
                    .then(retried => {
                    if (retried === 0)
                        return keepForSend() ?? logNoop();
                })
                    .catch(onAckError);
            }, exports.ACK_RECONCILE_DELAY_MS);
            timer.unref?.();
        })
            .catch(onAckError);
        const ackPayload = {
            id: messageId,
            messageId,
            status,
            ack: (0, message_status_util_1.deliveryStatusToAck)(status),
            ...(chatId ? { chatId } : {}),
        };
        const announce = () => {
            this.eventsGateway.emitMessageAck(id, ackPayload);
            void this.webhookService.dispatch(id, 'message.ack', ackPayload);
            if (status === 'failed') {
                void this.webhookService.dispatch(id, 'message.failed', { ...ackPayload });
            }
            void this.hookManager.execute('message:ack', { messageId, status, ack: (0, message_status_util_1.deliveryStatusToAck)(status) }, { sessionId: id, source: 'Engine' });
        };
        if (!receiptChat) {
            if (messageStatus)
                void advance(() => this.advanceAck(id, messageId, messageStatus));
            announce();
            return;
        }
        this.enqueueMessageMutation(id, messageId, async () => {
            let verdict;
            try {
                verdict = await this.receiptVerdict(id, messageId, receiptChat, inFlight);
            }
            catch (error) {
                if (!this.engines.isLive(id, engine))
                    return;
                announce();
                return keepAck(error);
            }
            if (verdict === 'foreign' || !this.engines.isLive(id, engine))
                return;
            announce();
            if (!messageStatus)
                return;
            const target = messageStatus;
            const judged = async () => (await this.receiptVerdict(id, messageId, receiptChat, inFlight)) === 'stored'
                ? this.advanceAck(id, messageId, target)
                : 0;
            await advance(verdict === 'stored' ? () => this.advanceAck(id, messageId, target) : () => Promise.resolve(0), judged);
        });
    }
    async receiptVerdict(id, messageId, chatId, inFlight) {
        try {
            const row = await this.messageRepository.findOne({
                where: { sessionId: id, waMessageId: messageId },
                select: { chatId: true, direction: true, author: true, engineRef: true },
            });
            const ref = row ?? (this.inboundInFlight.get(`${id}:${messageId}`) ?? inFlight)?.ref;
            if (!ref)
                return 'absent';
            const foreign = await (0, message_mutation_guard_1.receiptTargetsForeignRowPersisted)(ref, chatId, this.lidMappingStore ? jid => this.lidMappingStore.findPhoneForLid(jid) : undefined);
            if (!foreign)
                return row ? 'stored' : 'absent';
            this.logForeignReceipt(id, messageId, chatId);
            return 'foreign';
        }
        catch (error) {
            if ((0, recovery_queue_1.isDatabaseUnavailable)(error))
                throw error;
            return 'absent';
        }
    }
    logForeignReceipt(id, messageId, chatId) {
        this.logger.warn('Dropping a receipt that names a message of another chat', {
            sessionId: id,
            messageId,
            chatId,
            action: 'message_ack_foreign_chat',
        });
    }
    handleMessageReceipt(id, engine, event) {
        if (!this.engines.isLive(id, engine))
            return;
        const payload = {
            id: event.messageId,
            messageId: event.messageId,
            chatId: event.chatId,
            participant: event.participant,
            status: event.status,
            timestamp: event.timestamp,
        };
        this.eventsGateway.emitMessageReceipt(id, payload);
        void this.webhookService.dispatch(id, 'message.receipt', payload);
    }
    advanceAck(id, messageId, messageStatus, target = { sessionId: id, waMessageId: messageId }) {
        return this.messageRepository
            .update({ ...target, status: (0, typeorm_2.In)((0, message_status_util_1.ackStatusTransitionFrom)(messageStatus)) }, { status: messageStatus })
            .then(result => result.affected ?? 0);
    }
    handleMessageRevoked(id, engine, message, actor) {
        if (!this.engines.isLive(id, engine))
            return;
        this.logger.debug(`Message revoked: ${message.id}`, {
            sessionId: id,
            messageId: message.id,
            action: 'message_revoked',
        });
        const revokedWaMessageId = message.revokedId ?? message.id;
        if (message.chatId === 'status@broadcast')
            this.removeDeletedStory(id, revokedWaMessageId, actor);
        const source = actor
            ? { kind: 'revoke', chatId: message.chatId, fromMe: actor.fromMe, author: actor.participant, admin: actor.admin }
            : undefined;
        const apply = () => {
            void this.recordRevoke(id, revokedWaMessageId, source, true);
            const revokedPayload = message;
            void this.webhookService.dispatch(id, 'message.revoked', revokedPayload);
            this.eventsGateway.emitMessageRevoked(id, revokedPayload);
        };
        if (!source) {
            apply();
            return;
        }
        void this.changeInFlight(id, revokedWaMessageId, source, (needsRow, inFlight) => {
            if (inFlight && !needsRow) {
                this.holdRevoked(id, inFlight);
                inFlight.revokeAnnounced = true;
            }
            void this.mutationProjector.storedRowVerdict(id, revokedWaMessageId, source).then(verdict => {
                if (!this.engines.isLive(id, engine))
                    return;
                if (verdict.reason || (needsRow && !verdict.exists)) {
                    if (verdict.reason) {
                        this.logger.warn('Dropping a revoke aimed at a message of another chat or sender', {
                            sessionId: id,
                            messageId: revokedWaMessageId,
                            reason: verdict.reason,
                        });
                    }
                    return;
                }
                apply();
            });
        });
    }
    async persistHistoryMessages(id, engine, messages) {
        try {
            return await this.storeHistory(id, messages, () => this.engines.isLive(id, engine));
        }
        catch (error) {
            if (!(0, recovery_queue_1.isDatabaseUnavailable)(error))
                throw error;
            this.keepHistory(id, messages, error);
            return [];
        }
    }
    storeHistory(id, messages, isLive) {
        return (0, message_history_projector_1.persistHistoryMessages)(this.messageRepository, this.configService, id, messages, this.logger, isLive, row => {
            if (!isLive())
                return;
            void this.hookManager
                .execute('message:persisted', { sessionId: id, message: row }, { sessionId: id, source: 'SessionService' })
                .catch(() => undefined);
        }, this.lidMappingStore ? jid => this.lidMappingStore.findPhoneForLid(jid) : undefined);
    }
    applyReactionQueued(id, event) {
        void this.changeInFlight(id, event.messageId, { kind: 'reaction', chatId: event.chatId }, (needsRow, entry) => {
            if (entry && !needsRow)
                (entry.reactions ??= {})[event.senderId] = event.reaction ?? '';
            this.mutationProjector.applyReactionQueued(id, event, needsRow);
        });
    }
    applyMessageEditQueued(id, message) {
        const source = { kind: 'edit', chatId: message.chatId, fromMe: message.fromMe, author: message.author };
        void this.changeInFlight(id, message.messageId, source, (needsRow, entry) => {
            if (entry && !needsRow && entry.revoked)
                return;
            if (entry && !needsRow)
                this.holdEdit(entry, message.body);
            this.mutationProjector.applyMessageEditQueued(id, message, needsRow);
        });
    }
    changeInFlight(id, messageId, source, ready) {
        const key = `${id}:${messageId}`;
        const entry = this.inboundInFlight.get(key);
        const foreign = entry?.ref && source?.chatId ? (0, message_mutation_guard_1.mutationTargetsForeignRow)(entry.ref, source) : null;
        if (!entry?.changes?.pending && (!foreign || !this.lidMappingStore)) {
            ready(foreign !== null, entry);
            return;
        }
        const changes = (entry.changes ??= {});
        const ref = entry.ref;
        const engine = this.engines.get(id);
        const pending = (changes.pending ?? Promise.resolve())
            .then(async () => {
            if (this.engines.get(id) !== engine)
                return;
            const current = this.inboundInFlight.get(key);
            if (current?.changes !== changes || current.ref !== ref)
                return;
            const reason = current.ref && source?.chatId
                ? await (0, message_mutation_guard_1.mutationTargetsForeignRowPersisted)(current.ref, source, this.lidMappingStore ? jid => this.lidMappingStore.findPhoneForLid(jid) : undefined)
                : null;
            const target = this.inboundInFlight.get(key);
            if (this.engines.get(id) !== engine || target?.changes !== changes || target.ref !== ref)
                return;
            ready(reason !== null, target);
        })
            .catch(err => {
            this.logger.warn('Unable to prepare a change for an arriving message', { error: String(err) });
        });
        changes.pending = pending;
        void pending.finally(() => {
            if (changes.pending === pending)
                delete changes.pending;
        });
        return pending;
    }
    waitForInFlightChanges(id, messageId) {
        const key = `${id}:${messageId}`;
        if (!this.inboundInFlight.get(key)?.changes?.pending)
            return;
        return (async () => {
            let pending;
            while ((pending = this.inboundInFlight.get(key)?.changes?.pending))
                await pending;
        })();
    }
    enqueueMessageMutation(id, messageId, work) {
        this.mutationProjector.enqueueMessageMutation(id, messageId, work);
    }
    recordOutboundMessageEdit(sessionId, messageId, body, source) {
        let stored;
        const pending = this.changeInFlight(sessionId, messageId, source, (needsRow, entry) => {
            if (entry && !needsRow) {
                this.holdEdit(entry, body);
                entry.edited = true;
            }
            stored = this.mutationProjector.recordOutboundMessageEdit(sessionId, messageId, body, source);
        });
        return Promise.resolve(pending).then(() => stored);
    }
    dispatchStatusReceived(sessionId, row) {
        const payload = {
            sessionId,
            statusId: row.waStatusId,
            contact: {
                id: row.contactJid,
                ...(row.contactName ? { name: row.contactName } : {}),
                ...(row.contactPushName ? { pushName: row.contactPushName } : {}),
            },
            type: row.type,
            ...(row.caption ? { caption: row.caption } : {}),
            hasMedia: Boolean(row.mediaPath) && !row.mediaOmitted,
            mediaOmitted: row.mediaOmitted,
            ...(row.omitReason ? { omitReason: row.omitReason } : {}),
            postedAt: row.postedAt,
            expiresAt: row.expiresAt,
        };
        void this.webhookService.dispatch(sessionId, 'status.received', payload);
        this.eventsGateway.emitStatusReceived(sessionId, payload);
    }
};
exports.MessageProjector = MessageProjector;
exports.MessageProjector = MessageProjector = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, typeorm_1.InjectRepository)(message_entity_1.Message, 'data')),
    __param(1, (0, typeorm_1.InjectRepository)(session_entity_1.Session, 'data')),
    __param(8, (0, common_1.Optional)()),
    __param(9, (0, common_1.Optional)()),
    __param(10, (0, common_1.Optional)()),
    __param(11, (0, common_1.Optional)()),
    __param(12, (0, common_1.Optional)()),
    __param(13, (0, common_1.Optional)()),
    __param(14, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [typeorm_2.Repository,
        typeorm_2.Repository,
        engine_registry_service_1.EngineRegistry,
        events_gateway_1.EventsGateway,
        webhook_service_1.WebhookService,
        hooks_1.HookManager,
        status_store_service_1.StatusStoreService,
        session_lid_resolver_service_1.SessionLidResolver,
        config_1.ConfigService,
        chat_media_archive_service_1.ChatMediaArchiveService,
        automation_rules_service_1.AutomationRulesService,
        lid_mapping_store_service_1.LidMappingStoreService,
        session_ownership_service_1.SessionOwnershipService,
        baileys_message_store_service_1.BaileysMessageStoreService,
        baileys_chat_state_store_service_1.ChatStateStoreService])
], MessageProjector);
//# sourceMappingURL=message-projector.service.js.map