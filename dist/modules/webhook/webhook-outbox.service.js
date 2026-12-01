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
exports.WebhookOutboxService = exports.MESSAGE_CHANGE_EVENTS = exports.LOST_COPY_ERROR = exports.MESSAGE_DELIVERY_EVENTS = exports.OUTBOX_UNREADABLE_RETRY_MS = exports.OUTBOX_OPEN_BATCH_CHUNK_SIZE = void 0;
exports.messageDeliveryKeys = messageDeliveryKeys;
exports.messageEditKeys = messageEditKeys;
exports.redactedMessagePayload = redactedMessagePayload;
exports.editedMessagePayload = editedMessagePayload;
exports.changedMessagePayload = changedMessagePayload;
const common_1 = require("@nestjs/common");
const typeorm_1 = require("@nestjs/typeorm");
const node_crypto_1 = require("node:crypto");
const typeorm_2 = require("typeorm");
const webhook_outbox_event_entity_1 = require("./entities/webhook-outbox-event.entity");
const logger_service_1 = require("../../common/services/logger.service");
const shutdown_budget_1 = require("../../common/services/shutdown-budget");
const batched_prune_1 = require("../../common/utils/batched-prune");
const recovery_queue_1 = require("../../common/utils/recovery-queue");
const recovery_journal_1 = require("../../common/utils/recovery-journal");
const guarded_interval_1 = require("../../common/utils/guarded-interval");
const db_errors_1 = require("../../common/utils/db-errors");
const DEFAULT_OUTBOX_RETENTION_DAYS = 7;
const DEFAULT_OUTBOX_PRUNE_MAX_ROWS = 100_000;
const CAPPED_PRUNE_FOLLOW_UP_MS = 60_000;
const OUTBOX_PRUNE_SHUTDOWN_WAIT_MS = shutdown_budget_1.SHUTDOWN_MAINTENANCE_WAIT_MS;
exports.OUTBOX_OPEN_BATCH_CHUNK_SIZE = 90;
exports.OUTBOX_UNREADABLE_RETRY_MS = 60 * 60 * 1000;
const UNREADABLE_MAX = 1000;
const OPEN_STATES = ['pending', 'queued'];
exports.MESSAGE_DELIVERY_EVENTS = ['message.received', 'message.sent'];
function messageDeliveryKeys(sessionId, waMessageId) {
    const prefix = `msg_${sessionId}_${waMessageId}_`;
    return { pattern: `${prefix.replace(/[\\%_]/g, ch => `\\${ch}`)}%`, keyFor: webhookId => `${prefix}${webhookId}` };
}
function messageEditKeys(sessionId, waMessageId) {
    return `${`edit_${sessionId}_${waMessageId}`.replace(/[\\%_]/g, ch => `\\${ch}`)}%`;
}
const UNWRITTEN_COPIES_MAX = 10_000;
const UNWRITTEN_COPIES_MAX_BYTES = recovery_queue_1.RECOVERY_MAX_BYTES;
const UNWRITTEN_SHED_MAX_BYTES = 16 * 1024 * 1024;
exports.LOST_COPY_ERROR = 'Not sent: its kept copy was dropped while the database could not answer, so a change of its message could not reach it';
const MESSAGE_IDENTITY_FIELDS = ['id', 'messageId', 'chatId', 'fromMe', 'author', 'sender'];
const messageIdOf = (event, data) => {
    const id = exports.MESSAGE_CHANGE_EVENTS.includes(event) ? data?.messageId : data?.id;
    return typeof id === 'string' && id ? id : undefined;
};
const unwrittenKey = (webhookId, idempotencyKey, event) => `${webhookId}\u0000${idempotencyKey}\u0000${event}`;
const splitUnwrittenKey = (key) => {
    const [webhookId, idempotencyKey, event] = key.split('\u0000');
    return [webhookId, idempotencyKey, event];
};
const copyBytes = (key, copy) => key.length + copy.event.length + JSON.stringify(copy.data).length + JSON.stringify(copy.engineRef).length;
exports.MESSAGE_CHANGE_EVENTS = ['message.edited'];
function redactedMessagePayload(payload) {
    const { media, quotedMessage, call, buttons, button, location, order, product, poll, mentionedIds, isForwarded, forwardingScore, edited, ...kept } = payload;
    return { ...kept, body: '', type: 'revoked' };
}
function editedMessagePayload(payload, body) {
    return payload.type === 'revoked' ? payload : { ...payload, body, edited: true };
}
function changedMessagePayload(payload, change) {
    if (change.kind === 'close')
        return null;
    return change.kind === 'redact' ? redactedMessagePayload(payload) : editedMessagePayload(payload, change.body);
}
let WebhookOutboxService = class WebhookOutboxService {
    outbox;
    journal;
    logger = (0, logger_service_1.createLogger)('WebhookOutboxService');
    stopPruneInterval;
    pruneFollowUp;
    pruneMaxRows = DEFAULT_OUTBOX_PRUNE_MAX_ROWS;
    inFlightPrunes = new Set();
    stopped = false;
    unreadableUntil = new Map();
    heldMessages = new Map();
    unwritten = new Map();
    unwrittenFresh = new Set();
    unwrittenChanged = new Set();
    contentBytes = 0;
    unwrittenShed = new Set();
    shedBytes = 0;
    queuedByMessage = new Map();
    constructor(outbox, journal) {
        this.outbox = outbox;
        this.journal = journal;
        if (!journal)
            return;
        journal.snapshot('copy', () => this.journaledCopies());
        for (const [key, value] of journal.take('copy'))
            if (!this.restoreCopy(key, value))
                journal.del('copy', key);
        this.boundUnwritten();
    }
    restoreCopy(journaled, value) {
        const v = value;
        if (typeof v?.s !== 'string' || typeof v.e !== 'string' || typeof v.q !== 'string' || typeof v.d !== 'object') {
            return false;
        }
        const [webhookId, idempotencyKey] = splitUnwrittenKey(journaled);
        const key = unwrittenKey(webhookId, idempotencyKey, v.e);
        const copy = {
            sessionId: v.s,
            event: v.e,
            data: v.d,
            engineRef: v.r ?? null,
            bytes: 0,
            ...(v.h ? { shed: true } : {}),
            ...(v.c === 'redact' || v.c === 'rewrite' ? { changed: v.c } : {}),
            queued: v.q,
            messageId: typeof v.m === 'string' ? v.m : messageIdOf(v.e, v.d),
            ...(v.l === 'kept' || v.l === 'taken' ? { lost: v.l } : {}),
        };
        copy.bytes = copyBytes(key, copy);
        this.unwritten.set(key, copy);
        this.unwrittenSet(copy)?.add(key);
        this.countUnwritten(copy, copy.bytes);
        this.indexQueued(copy, true);
        if (key !== journaled) {
            this.journal?.del('copy', journaled);
            this.journalCopy(key, copy);
        }
        return true;
    }
    indexQueued(copy, add) {
        if (copy.queued === undefined || copy.messageId === undefined)
            return;
        const message = `${copy.sessionId}\u0000${copy.messageId}`;
        const jobs = this.queuedByMessage.get(message) ?? new Map();
        if (add)
            jobs.set(copy.queued, exports.MESSAGE_CHANGE_EVENTS.includes(copy.event));
        else
            jobs.delete(copy.queued);
        if (jobs.size)
            this.queuedByMessage.set(message, jobs);
        else
            this.queuedByMessage.delete(message);
    }
    *journaledCopies() {
        for (const [key, copy] of this.unwritten)
            if (copy.queued !== undefined)
                yield [key, this.journalEntry(copy)];
    }
    journalEntry(copy) {
        const { sessionId: s, event: e, data: d, engineRef: r, shed: h, changed: c, queued, messageId: m, lost: l } = copy;
        return { s, e, d, r, h, c, q: queued, m, l };
    }
    journalCopy(key, copy) {
        if (this.journal && copy.queued !== undefined)
            this.journal.put('copy', key, this.journalEntry(copy));
    }
    holdMessage(sessionId, waMessageId, held) {
        const key = messageDeliveryKeys(sessionId, waMessageId).keyFor('');
        if (held)
            this.heldMessages.set(key, held);
        else
            this.heldMessages.delete(key);
    }
    isMessageHeld(idempotencyKey, webhookId, delivery) {
        if (this.heldMessages.size === 0)
            return false;
        if (idempotencyKey.endsWith(`_${webhookId}`) && this.heldMessages.has(idempotencyKey.slice(0, -webhookId.length))) {
            return true;
        }
        const messageId = delivery && exports.MESSAGE_CHANGE_EVENTS.includes(delivery.event) ? delivery.data?.messageId : undefined;
        return (typeof messageId === 'string' &&
            this.heldMessages.get(messageDeliveryKeys(delivery.sessionId, messageId).keyFor('')) === 'revoke');
    }
    onModuleInit() {
        const parsed = Number.parseInt(process.env.WEBHOOK_OUTBOX_RETENTION_DAYS ?? '', 10);
        let days = Number.isInteger(parsed) ? parsed : DEFAULT_OUTBOX_RETENTION_DAYS;
        if (days <= 0) {
            this.logger.warn(`WEBHOOK_OUTBOX_RETENTION_DAYS=${String(process.env.WEBHOOK_OUTBOX_RETENTION_DAYS)} would let the ` +
                `outbound delivery record grow without bound; falling back to ${DEFAULT_OUTBOX_RETENTION_DAYS} days`);
            days = DEFAULT_OUTBOX_RETENTION_DAYS;
        }
        const onError = (err) => this.logger.error('Outbound delivery record prune failed', String(err));
        const run = async () => {
            const n = await this.pruneSettled(days);
            if (n > 0)
                this.logger.log(`Pruned ${n} settled outbound delivery record(s) older than ${days} day(s)`);
            if (n >= this.pruneMaxRows && !this.stopped) {
                this.logger.warn('Outbound delivery record prune hit its cap; expired rows remain, running again shortly', {
                    action: 'webhook_outbox_prune_capped',
                });
                clearTimeout(this.pruneFollowUp);
                this.pruneFollowUp = setTimeout(() => void run().catch(onError), CAPPED_PRUNE_FOLLOW_UP_MS);
                this.pruneFollowUp.unref?.();
            }
        };
        this.stopPruneInterval = (0, guarded_interval_1.startGuardedInterval)(run, 24 * 60 * 60 * 1000, onError);
    }
    async onModuleDestroy() {
        this.stopped = true;
        this.stopPruneInterval?.();
        this.stopPruneInterval = undefined;
        clearTimeout(this.pruneFollowUp);
        if (this.inFlightPrunes.size === 0)
            return;
        let timer;
        try {
            await Promise.race([
                Promise.all([...this.inFlightPrunes]),
                new Promise(resolve => {
                    timer = setTimeout(resolve, OUTBOX_PRUNE_SHUTDOWN_WAIT_MS);
                    timer.unref();
                }),
            ]);
        }
        finally {
            clearTimeout(timer);
        }
    }
    async pruneSettled(olderThanDays, maxRows = this.pruneMaxRows) {
        if (this.stopped || maxRows <= 0 || this.inFlightPrunes.size > 0)
            return 0;
        const cutoff = new Date();
        cutoff.setDate(cutoff.getDate() - olderThanDays);
        const task = (async () => {
            const settled = { state: (0, typeorm_2.In)(['dispatched', 'delivered', 'failed']), createdAt: (0, typeorm_2.LessThan)(cutoff) };
            const settledDeleted = await (0, batched_prune_1.pruneInBatches)({
                repository: this.outbox,
                where: { ...settled, engineRef: (0, typeorm_2.IsNull)() },
                maxRows,
                stopped: () => this.stopped,
            });
            let remaining = Math.max(0, maxRows - settledDeleted);
            if (remaining <= 0 || this.stopped)
                return settledDeleted;
            const moved = { ...settled, engineRef: (0, typeorm_2.Not)((0, typeorm_2.IsNull)()) };
            const hasMoved = typeof this.outbox.exists === 'function' && (await this.outbox.exists({ where: moved }));
            const movedDeleted = hasMoved
                ? await (0, batched_prune_1.pruneInBatches)({
                    repository: this.outbox,
                    where: {
                        ...moved,
                        idempotencyKey: (0, typeorm_2.Raw)(key => `NOT EXISTS (SELECT 1 FROM "webhook_delivery_failures" "kept" WHERE "kept"."idempotencyKey" = ${key} AND "kept"."payload" IS NOT NULL)`),
                    },
                    maxRows: remaining,
                    stopped: () => this.stopped,
                })
                : 0;
            remaining -= movedDeleted;
            if (remaining <= 0 || this.stopped)
                return settledDeleted + movedDeleted;
            const hasLegacyNulls = typeof this.outbox.exists === 'function'
                ? await this.outbox.exists({ where: { state: (0, typeorm_2.IsNull)(), createdAt: (0, typeorm_2.LessThan)(cutoff) } })
                : true;
            if (!hasLegacyNulls || this.stopped)
                return settledDeleted + movedDeleted;
            const legacyDeleted = await (0, batched_prune_1.pruneInBatches)({
                repository: this.outbox,
                where: { state: (0, typeorm_2.IsNull)(), createdAt: (0, typeorm_2.LessThan)(cutoff) },
                maxRows: remaining,
                stopped: () => this.stopped,
            });
            return settledDeleted + movedDeleted + legacyDeleted;
        })();
        const settled = task.then(() => undefined, () => undefined);
        this.inFlightPrunes.add(settled);
        void settled.finally(() => this.inFlightPrunes.delete(settled));
        return task;
    }
    async open(row) {
        try {
            await this.outbox.insert({
                webhookId: row.webhookId,
                sessionId: row.sessionId,
                event: row.event,
                idempotencyKey: row.idempotencyKey,
                deliveryId: row.deliveryId,
                payload: row.payload,
                engineRef: row.engineRef ?? null,
                state: 'pending',
                attempts: 0,
            });
        }
        catch (error) {
            if ((0, db_errors_1.isUniqueViolation)(error))
                return;
            this.logger.warn(`Could not record outbound delivery ${row.deliveryId}: ${String(error)}`);
        }
    }
    async openBatch(rows, manager) {
        if (rows.length === 0)
            return [];
        const execute = async () => {
            const targetRepo = manager ? manager.getRepository(webhook_outbox_event_entity_1.WebhookOutboxEvent) : this.outbox;
            if (!manager && typeof targetRepo.createQueryBuilder !== 'function') {
                await Promise.all(rows.map(row => this.open(row)));
                return [...rows];
            }
            const connection = manager?.connection ?? this.outbox.manager?.connection;
            const supportsReturning = connection?.driver?.isReturningSqlSupported?.('insert') === true;
            const inserted = [];
            for (let offset = 0; offset < rows.length; offset += exports.OUTBOX_OPEN_BATCH_CHUNK_SIZE) {
                const chunk = rows.slice(offset, offset + exports.OUTBOX_OPEN_BATCH_CHUNK_SIZE);
                const qb = manager ? manager.createQueryBuilder() : targetRepo.createQueryBuilder();
                if (supportsReturning) {
                    const result = await qb
                        .insert()
                        .into(webhook_outbox_event_entity_1.WebhookOutboxEvent)
                        .values(chunk.map(row => ({
                        webhookId: row.webhookId,
                        sessionId: row.sessionId,
                        event: row.event,
                        idempotencyKey: row.idempotencyKey,
                        deliveryId: row.deliveryId,
                        payload: row.payload,
                        engineRef: row.engineRef ?? null,
                        state: 'pending',
                        attempts: 0,
                    })))
                        .orIgnore()
                        .returning(['webhookId', 'idempotencyKey'])
                        .updateEntity(false)
                        .execute();
                    const insertedKeys = new Set((Array.isArray(result.raw)
                        ? result.raw
                        : []).map(r => `${r.webhookId ?? ''}\u0000${r.idempotencyKey ?? ''}`));
                    for (const row of chunk) {
                        const key = `${row.webhookId}\u0000${row.idempotencyKey}`;
                        if (!insertedKeys.has(key))
                            continue;
                        insertedKeys.delete(key);
                        inserted.push(row);
                    }
                    continue;
                }
                const tagged = chunk.map(row => ({ id: (0, node_crypto_1.randomUUID)(), row }));
                await qb
                    .insert()
                    .into(webhook_outbox_event_entity_1.WebhookOutboxEvent)
                    .values(tagged.map(({ id, row }) => ({
                    id,
                    webhookId: row.webhookId,
                    sessionId: row.sessionId,
                    event: row.event,
                    idempotencyKey: row.idempotencyKey,
                    deliveryId: row.deliveryId,
                    payload: row.payload,
                    engineRef: row.engineRef ?? null,
                    state: 'pending',
                    attempts: 0,
                })))
                    .orIgnore()
                    .updateEntity(false)
                    .execute();
                if (typeof targetRepo.find !== 'function') {
                    inserted.push(...chunk);
                    continue;
                }
                const present = await targetRepo.find({
                    select: { id: true },
                    where: { id: (0, typeorm_2.In)(tagged.map(t => t.id)) },
                });
                const insertedIds = new Set(present.map(r => r.id));
                for (const entry of tagged) {
                    if (insertedIds.has(entry.id))
                        inserted.push(entry.row);
                }
            }
            return inserted;
        };
        if (manager) {
            return execute();
        }
        try {
            return await execute();
        }
        catch (error) {
            this.logger.warn(`Could not record ${rows.length} outbound delivery record(s): ${String(error)}`);
            return null;
        }
    }
    async updatePendingPayload(webhookId, idempotencyKey, payload) {
        try {
            const result = await this.outbox.update({ webhookId, idempotencyKey, state: (0, typeorm_2.In)(OPEN_STATES), payload: (0, typeorm_2.Not)((0, typeorm_2.IsNull)()) }, { payload });
            return (result.affected ?? 0) > 0;
        }
        catch (error) {
            this.logger.warn(`Could not update pending outbound delivery payload: ${String(error)}`);
            return false;
        }
    }
    async closePendingForMessage(sessionId, waMessageId, shouldApply) {
        await this.changeOpenForMessage(sessionId, waMessageId, { kind: 'close' }, shouldApply).catch((error) => this.logger.warn(`Could not close pending outbound deliveries for message ${waMessageId}: ${String(error)}`));
    }
    async changeOpenForMessage(sessionId, waMessageId, change, shouldApply, passes) {
        if (!waMessageId)
            return;
        if (change.kind !== 'rewrite')
            await this.closeOpenEditsForMessage(sessionId, waMessageId, shouldApply);
        const rows = await this.findPendingForMessage(sessionId, waMessageId);
        const matching = [];
        for (const row of rows) {
            if (!row.payload || (shouldApply && !(await shouldApply(row.payload, row.engineRef))))
                continue;
            matching.push(row);
        }
        if (matching.length === 0)
            return;
        if (change.kind === 'close') {
            await this.outbox.update({ id: (0, typeorm_2.In)(matching.map(row => row.id)), state: (0, typeorm_2.In)(OPEN_STATES) }, { state: 'dispatched', payload: null, lastAttemptAt: new Date() });
            return;
        }
        for (const row of matching) {
            const payload = changedMessagePayload(row.payload, change);
            const closed = payload && passes && !(await passes(row, payload));
            await this.outbox.update({ id: row.id, state: (0, typeorm_2.In)(OPEN_STATES), payload: (0, typeorm_2.Not)((0, typeorm_2.IsNull)()) }, (closed
                ? { state: 'dispatched', payload: null, lastAttemptAt: new Date() }
                : { payload }));
        }
    }
    async closeOpenEditsForMessage(sessionId, waMessageId, shouldApply) {
        if (typeof this.outbox.createQueryBuilder !== 'function')
            return;
        const rows = await this.outbox
            .createQueryBuilder('o')
            .where('o.sessionId = :sessionId', { sessionId })
            .andWhere('o.event IN (:...events)', { events: exports.MESSAGE_CHANGE_EVENTS })
            .andWhere('o.state IN (:...states)', { states: OPEN_STATES })
            .andWhere('o.payload IS NOT NULL')
            .andWhere("o.idempotencyKey LIKE :pattern ESCAPE '\\'", { pattern: messageEditKeys(sessionId, waMessageId) })
            .addSelect('o.engineRef')
            .getMany();
        const matching = [];
        for (const row of rows) {
            if (row.payload?.messageId !== waMessageId)
                continue;
            if (shouldApply && !(await shouldApply(row.payload, row.engineRef)))
                continue;
            matching.push(row.id);
        }
        if (matching.length === 0)
            return;
        await this.outbox.update({ id: (0, typeorm_2.In)(matching), state: (0, typeorm_2.In)(OPEN_STATES) }, { state: 'dispatched', payload: null, lastAttemptAt: new Date() });
    }
    redactPendingForMessage(sessionId, waMessageId, shouldApply) {
        return this.changeOpenForMessage(sessionId, waMessageId, { kind: 'redact' }, shouldApply).catch((error) => this.logger.warn(`Could not redact pending outbound deliveries for message ${waMessageId}: ${String(error)}`));
    }
    rewritePendingForMessage(sessionId, waMessageId, body, shouldApply) {
        return this.changeOpenForMessage(sessionId, waMessageId, { kind: 'rewrite', body }, shouldApply).catch((error) => this.logger.warn(`Could not rewrite pending outbound deliveries for message ${waMessageId}: ${String(error)}`));
    }
    async engineRefsFor(webhookKeys) {
        const refs = new Map();
        if (webhookKeys.length === 0)
            return refs;
        const rows = await this.outbox.find({
            select: { webhookId: true, idempotencyKey: true, engineRef: true },
            where: { idempotencyKey: (0, typeorm_2.In)(webhookKeys.map(k => k.idempotencyKey)), engineRef: (0, typeorm_2.Not)((0, typeorm_2.IsNull)()) },
        });
        for (const row of rows)
            if (row.engineRef)
                refs.set(`${row.webhookId}\u0000${row.idempotencyKey}`, row.engineRef);
        return refs;
    }
    async findPendingForMessage(sessionId, waMessageId) {
        const { pattern, keyFor } = messageDeliveryKeys(sessionId, waMessageId);
        const candidates = typeof this.outbox.createQueryBuilder === 'function'
            ? await this.outbox
                .createQueryBuilder('o')
                .where('o.sessionId = :sessionId', { sessionId })
                .andWhere('o.event IN (:...events)', { events: exports.MESSAGE_DELIVERY_EVENTS })
                .andWhere('o.state IN (:...states)', { states: OPEN_STATES })
                .andWhere('o.payload IS NOT NULL')
                .andWhere("o.idempotencyKey LIKE :pattern ESCAPE '\\'", { pattern })
                .addSelect('o.engineRef')
                .getMany()
            : await this.outbox.find({
                where: {
                    sessionId,
                    event: (0, typeorm_2.In)(exports.MESSAGE_DELIVERY_EVENTS),
                    state: (0, typeorm_2.In)(OPEN_STATES),
                    payload: (0, typeorm_2.Not)((0, typeorm_2.IsNull)()),
                },
            });
        return candidates.filter(row => row.idempotencyKey === keyFor(row.webhookId));
    }
    holdUnwritten(rows) {
        for (const row of rows) {
            this.forgetUnwritten(row.webhookId, row.idempotencyKey, row.event);
            const key = unwrittenKey(row.webhookId, row.idempotencyKey, row.event);
            const copy = {
                sessionId: row.sessionId,
                event: row.event,
                data: row.payload,
                engineRef: row.engineRef ?? null,
                bytes: 0,
                messageId: messageIdOf(row.event, row.payload),
            };
            copy.bytes = copyBytes(key, copy);
            this.unwritten.set(key, copy);
            this.unwrittenSet(copy)?.add(key);
            this.countUnwritten(copy, copy.bytes);
        }
        this.boundUnwritten();
    }
    unwrittenCopy(webhookId, idempotencyKey, event) {
        const copy = this.unwritten.get(unwrittenKey(webhookId, idempotencyKey, event));
        if (copy?.lost)
            return copy.lost === 'taken' ? null : undefined;
        return copy?.shed && copy.data ? undefined : copy?.data;
    }
    forgetUnqueued(webhookId, idempotencyKey, event) {
        if (this.unwritten.get(unwrittenKey(webhookId, idempotencyKey, event))?.queued === undefined) {
            this.forgetUnwritten(webhookId, idempotencyKey, event);
        }
    }
    forgetUnwritten(webhookId, idempotencyKey, event) {
        const key = unwrittenKey(webhookId, idempotencyKey, event);
        const copy = this.unwritten.get(key);
        if (!copy)
            return;
        this.unwrittenSet(copy)?.delete(key);
        this.countUnwritten(copy, -copy.bytes);
        this.unwritten.delete(key);
        this.indexQueued(copy, false);
        if (copy.queued !== undefined)
            this.journal?.del('copy', key);
    }
    queuedCopyChanged;
    onQueuedCopyChanged(listener) {
        this.queuedCopyChanged = listener;
    }
    queuedCopiesOf(sessionId, waMessageId) {
        return [...(this.queuedByMessage.get(`${sessionId}\u0000${waMessageId}`) ?? [])];
    }
    messageHold(sessionId, waMessageId) {
        return this.heldMessages.get(messageDeliveryKeys(sessionId, waMessageId).keyFor(''));
    }
    hasUnwritten(webhookId, idempotencyKey, event) {
        return this.unwritten.has(unwrittenKey(webhookId, idempotencyKey, event));
    }
    queuedUnwritten(webhookId, idempotencyKey, deliveryId, event) {
        const key = unwrittenKey(webhookId, idempotencyKey, event);
        const copy = this.unwritten.get(key);
        if (!copy)
            return undefined;
        copy.queued = deliveryId;
        this.indexQueued(copy, true);
        this.journalCopy(key, copy);
        if (copy.lost)
            this.queuedCopyChanged?.(deliveryId, null, copy.lost);
        else if (copy.data === null || copy.changed)
            this.queuedCopyChanged?.(deliveryId, copy.data);
        return { sessionId: copy.sessionId, messageId: copy.messageId };
    }
    queuedCopies() {
        return [...this.unwritten]
            .filter(([, copy]) => copy.queued !== undefined)
            .map(([key, copy]) => {
            const [webhookId, idempotencyKey, event] = splitUnwrittenKey(key);
            const deliveryId = copy.queued;
            if (copy.lost)
                return { webhookId, idempotencyKey, event, deliveryId, lost: copy.lost };
            const changed = copy.data === null || copy.changed !== undefined;
            return { webhookId, idempotencyKey, event, deliveryId, ...(changed ? { change: copy.data } : {}) };
        });
    }
    unwrittenSet(copy) {
        if (!copy.data)
            return undefined;
        if (copy.shed)
            return this.unwrittenShed;
        return copy.changed ? this.unwrittenChanged : this.unwrittenFresh;
    }
    countUnwritten(copy, bytes) {
        const set = this.unwrittenSet(copy);
        if (set === this.unwrittenShed)
            this.shedBytes += bytes;
        else if (set)
            this.contentBytes += bytes;
    }
    setUnwrittenData(key, copy, data, came = {}) {
        const before = this.unwrittenSet(copy);
        this.countUnwritten(copy, -copy.bytes);
        copy.data = data;
        if (came.shed)
            copy.shed = true;
        if (came.changed && copy.changed !== 'redact')
            copy.changed = came.changed;
        copy.bytes = copyBytes(key, copy);
        const after = this.unwrittenSet(copy);
        if (before !== after) {
            before?.delete(key);
            after?.add(key);
        }
        this.countUnwritten(copy, copy.bytes);
        this.journalCopy(key, copy);
    }
    boundUnwritten() {
        const over = () => this.unwrittenFresh.size + this.unwrittenChanged.size > UNWRITTEN_COPIES_MAX
            ? 'count'
            : this.contentBytes > UNWRITTEN_COPIES_MAX_BYTES
                ? 'bytes'
                : undefined;
        for (const set of [this.unwrittenFresh, this.unwrittenChanged]) {
            for (const key of set) {
                const reason = over();
                if (!reason)
                    return this.boundShed();
                const copy = this.unwritten.get(key);
                const data = copy.data;
                if (copy.changed === 'redact') {
                    this.logLostCopy(key, copy, reason, 'The placeholder of the deleted message is let go: nothing is sent');
                    this.setUnwrittenData(key, copy, null);
                    if (copy.queued !== undefined)
                        this.queuedCopyChanged?.(copy.queued, null);
                    continue;
                }
                if (copy.changed === 'rewrite')
                    this.logLostCopy(key, copy, 'rewrite');
                else
                    this.logLostCopy(key, copy, reason);
                const identity = Object.fromEntries(MESSAGE_IDENTITY_FIELDS.filter(f => f in data).map(f => [f, data[f]]));
                this.setUnwrittenData(key, copy, identity, { shed: true });
            }
        }
        this.boundShed();
    }
    boundShed() {
        for (const key of this.unwrittenShed) {
            if (this.shedBytes <= UNWRITTEN_SHED_MAX_BYTES)
                break;
            const copy = this.unwritten.get(key);
            if (!exports.MESSAGE_DELIVERY_EVENTS.includes(copy.event) && !exports.MESSAGE_CHANGE_EVENTS.includes(copy.event)) {
                this.forgetUnwritten(...splitUnwrittenKey(key));
                this.logLostCopy(key, copy, 'dropped', 'Nothing of it is kept; its delivery sends what it holds');
                continue;
            }
            copy.lost = 'kept';
            copy.engineRef = null;
            this.setUnwrittenData(key, copy, null);
            if (copy.queued !== undefined)
                this.queuedCopyChanged?.(copy.queued, null, 'kept');
            this.logLostCopy(key, copy, 'dropped');
        }
    }
    logLostCopy(key, copy, reason, what) {
        const [webhookId, idempotencyKey] = splitUnwrittenKey(key);
        const shed = 'A revoke or a delete still withdraws it; an edit no longer rewrites it';
        const lost = what ??
            {
                count: shed,
                bytes: shed,
                dropped: 'Only what names its message is kept: its delivery is stopped and recorded as failed, not sent',
                rewrite: 'The edit is not applied: its content was let go',
            }[reason];
        this.logger.error(`A kept copy of a delivery with no outbox row lost what it held. ${lost}`, undefined, {
            sessionId: copy.sessionId,
            webhookId,
            idempotencyKey,
            event: copy.event,
            reason,
            action: 'webhook_copy_lost',
        });
    }
    async changeUnwrittenForMessage(sessionId, waMessageId, change, shouldApply, passes) {
        for (const [key, copy] of this.unwritten) {
            if (copy.lost === 'kept' && copy.sessionId === sessionId && copy.messageId === waMessageId) {
                if (exports.MESSAGE_CHANGE_EVENTS.includes(copy.event) && change.kind === 'rewrite')
                    continue;
                copy.lost = 'taken';
                this.journalCopy(key, copy);
                if (copy.queued !== undefined)
                    this.queuedCopyChanged?.(copy.queued, null, 'taken');
                continue;
            }
            if (copy.sessionId !== sessionId || !copy.data)
                continue;
            const edit = exports.MESSAGE_CHANGE_EVENTS.includes(copy.event) && copy.data.messageId === waMessageId;
            const message = exports.MESSAGE_DELIVERY_EVENTS.includes(copy.event) && copy.data.id === waMessageId;
            if (!(message || (edit && change.kind !== 'rewrite')))
                continue;
            if (shouldApply && !(await shouldApply(copy.data, copy.engineRef)))
                continue;
            const data = copy.shed || edit ? null : changedMessagePayload(copy.data, change);
            const taken = !data ||
                !passes ||
                (await Promise.resolve(passes({ webhookId: splitUnwrittenKey(key)[0], event: copy.event }, data)).catch(() => true));
            if (this.unwritten.get(key) !== copy)
                continue;
            if (copy.shed && change.kind === 'rewrite')
                this.logLostCopy(key, copy, 'rewrite');
            else {
                const changed = change.kind === 'close' ? undefined : change.kind;
                this.setUnwrittenData(key, copy, copy.shed || !taken ? null : data, { changed });
                if (copy.queued !== undefined)
                    this.queuedCopyChanged?.(copy.queued, copy.data);
            }
            this.boundUnwritten();
        }
    }
    async currentMessagePayload(webhookId, idempotencyKey, event) {
        const copy = this.unwritten.get(unwrittenKey(webhookId, idempotencyKey, event));
        if (copy) {
            if (copy.lost)
                return 'lost';
            return copy.shed && copy.data ? undefined : copy.data;
        }
        if (!exports.MESSAGE_DELIVERY_EVENTS.includes(event) && !exports.MESSAGE_CHANGE_EVENTS.includes(event))
            return undefined;
        let row;
        try {
            row = await this.outbox.findOne({
                where: { webhookId, idempotencyKey },
                select: { event: true, state: true, payload: true },
            });
        }
        catch (error) {
            if (error instanceof Error && error.name === 'SyntaxError')
                return undefined;
            throw error;
        }
        if (!row || row.event !== event)
            return undefined;
        if (row.state === 'dispatched' || row.state === 'failed')
            return null;
        return row.state && OPEN_STATES.includes(row.state) && row.payload ? row.payload : undefined;
    }
    async close(webhookId, idempotencyKey, state, event) {
        this.forgetUnwritten(webhookId, idempotencyKey, event);
        try {
            await this.outbox.update({ webhookId, idempotencyKey }, { state, payload: null, lastAttemptAt: new Date() });
        }
        catch (error) {
            this.logger.warn(`Could not close outbound delivery record: ${String(error)}`);
        }
    }
    async markQueued(webhookId, idempotencyKey, deliveryId) {
        try {
            await this.outbox.update({ webhookId, idempotencyKey, state: (0, typeorm_2.In)(['pending', 'queued']), payload: (0, typeorm_2.Not)((0, typeorm_2.IsNull)()) }, { state: 'queued', deliveryId, lastAttemptAt: new Date() });
        }
        catch (error) {
            this.logger.warn(`Could not record queued outbound delivery: ${String(error)}`);
        }
    }
    async markPending(webhookId, idempotencyKey, deliveryId) {
        try {
            await this.outbox.update({ webhookId, idempotencyKey, state: 'queued', deliveryId, payload: (0, typeorm_2.Not)((0, typeorm_2.IsNull)()) }, { state: 'pending' });
        }
        catch (error) {
            this.logger.warn(`Could not revert queued outbound delivery: ${String(error)}`);
        }
    }
    async findStale(olderThan, limit, afterId, onScanned) {
        const pending = { state: (0, typeorm_2.In)(['pending', 'queued']), payload: (0, typeorm_2.Not)((0, typeorm_2.IsNull)()), createdAt: (0, typeorm_2.LessThan)(olderThan) };
        const stale = afterId
            ? {
                ...pending,
                createdAt: (0, typeorm_2.And)((0, typeorm_2.LessThan)(olderThan), (0, typeorm_2.Raw)(alias => `(${alias}, "id") > (SELECT "createdAt", "id" FROM "webhook_outbox_events" WHERE "id" = :afterId)`, { afterId })),
            }
            : pending;
        const unreadable = this.unreadableIds(Date.now());
        const where = unreadable.length ? { ...stale, id: (0, typeorm_2.Not)((0, typeorm_2.In)(unreadable)) } : stale;
        const order = { createdAt: 'ASC', id: 'ASC' };
        let rows;
        try {
            rows = await this.outbox.find({ where, order, take: limit });
        }
        catch (error) {
            this.logger.warn('Reading a page of stranded deliveries failed; reading it row by row', {
                error: error instanceof Error ? error.message : String(error),
                action: 'webhook_outbox_page_unreadable',
            });
            const ids = await this.outbox.find({ select: { id: true }, where, order, take: limit });
            rows = [];
            for (const { id } of ids) {
                try {
                    const row = await this.outbox.findOneBy({ id });
                    if (row)
                        rows.push(row);
                }
                catch (rowError) {
                    this.logger.error('A stranded delivery could not be read and is skipped', rowError instanceof Error ? rowError.message : String(rowError), { id, action: 'webhook_outbox_row_unreadable' });
                    if ((rowError instanceof Error && rowError.name === 'SyntaxError') || !(0, db_errors_1.isTransientDbError)(rowError)) {
                        this.leaveOut(id, Date.now());
                    }
                }
            }
            const last = ids.at(-1);
            if (last)
                onScanned?.(last.id, ids.length);
        }
        return rows
            .filter((r) => r.payload !== null)
            .map(r => ({
            id: r.id,
            webhookId: r.webhookId,
            sessionId: r.sessionId,
            event: r.event,
            idempotencyKey: r.idempotencyKey,
            payload: r.payload,
            attempts: r.attempts,
            deliveryId: r.deliveryId,
            state: r.state,
        }));
    }
    unreadableIds(now) {
        for (const [id, until] of this.unreadableUntil) {
            if (until <= now)
                this.unreadableUntil.delete(id);
        }
        return [...this.unreadableUntil.keys()];
    }
    leaveOut(id, now) {
        this.unreadableUntil.delete(id);
        this.unreadableUntil.set(id, now + exports.OUTBOX_UNREADABLE_RETRY_MS);
        while (this.unreadableUntil.size > UNREADABLE_MAX) {
            this.unreadableUntil.delete(this.unreadableUntil.keys().next().value);
        }
    }
    async countAttempt(id, attempts) {
        try {
            const result = await this.outbox.update({ id, state: (0, typeorm_2.In)(['pending', 'queued']) }, { attempts: attempts + 1, lastAttemptAt: new Date() });
            return (result.affected ?? 0) > 0;
        }
        catch (error) {
            this.logger.warn(`Could not count a replay attempt: ${String(error)}`);
            return true;
        }
    }
};
exports.WebhookOutboxService = WebhookOutboxService;
exports.WebhookOutboxService = WebhookOutboxService = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, typeorm_1.InjectRepository)(webhook_outbox_event_entity_1.WebhookOutboxEvent, 'data')),
    __param(1, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [typeorm_2.Repository,
        recovery_journal_1.RecoveryJournal])
], WebhookOutboxService);
//# sourceMappingURL=webhook-outbox.service.js.map