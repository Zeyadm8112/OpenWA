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
exports.WebhookDeliveryService = exports.isAbortedBackoff = exports.UNKEPT_EVENTS = exports.FAILING_WEBHOOKS_MAX = exports.DEFAULT_WEBHOOK_SHUTDOWN_DRAIN_MS = void 0;
const common_1 = require("@nestjs/common");
const typeorm_1 = require("@nestjs/typeorm");
const typeorm_2 = require("typeorm");
const config_1 = require("@nestjs/config");
const bullmq_1 = require("@nestjs/bullmq");
const bullmq_2 = require("bullmq");
const promises_1 = require("node:timers/promises");
const node_crypto_1 = require("node:crypto");
const webhook_entity_1 = require("./entities/webhook.entity");
const webhook_outbox_service_1 = require("./webhook-outbox.service");
const webhook_delivery_failure_entity_1 = require("./entities/webhook-delivery-failure.entity");
const record_delivery_failure_1 = require("./utils/record-delivery-failure");
const deliver_once_1 = require("./utils/deliver-once");
const logger_service_1 = require("../../common/services/logger.service");
const shutdown_budget_1 = require("../../common/services/shutdown-budget");
Object.defineProperty(exports, "DEFAULT_WEBHOOK_SHUTDOWN_DRAIN_MS", { enumerable: true, get: function () { return shutdown_budget_1.DEFAULT_WEBHOOK_SHUTDOWN_DRAIN_MS; } });
const inline_media_1 = require("../../common/utils/inline-media");
const webhook_delivery_metrics_1 = require("../../common/metrics/webhook-delivery-metrics");
const queue_names_1 = require("../queue/queue-names");
const redis_connection_1 = require("../queue/redis-connection");
const idempotency_util_1 = require("./utils/idempotency.util");
const delivery_preflight_1 = require("./utils/delivery-preflight");
const filter_evaluator_1 = require("./filters/filter-evaluator");
const lid_mapping_store_service_1 = require("../../engine/identity/lid-mapping-store.service");
const ssrf_guard_1 = require("../../common/security/ssrf-guard");
const hooks_1 = require("../../core/hooks");
const concurrency_limiter_1 = require("../../common/utils/concurrency-limiter");
const wildcard_events_1 = require("../../common/utils/wildcard-events");
const recovery_queue_1 = require("../../common/utils/recovery-queue");
const recovery_journal_1 = require("../../common/utils/recovery-journal");
const plugin_loader_service_1 = require("../../core/plugins/plugin-loader.service");
const configuration_1 = require("../../config/configuration");
const parked_dispatch_1 = require("./parked-dispatch");
const job_hold_1 = require("./utils/job-hold");
const ORPHAN_COPY_CHECK_MS = 10 * 60 * 1000;
const JOB_HOLD_LEASE_MS = 60_000;
const JOB_HOLD_RENEW_MS = 20_000;
const WARN_JOB_MARK_EVERY_MS = 60_000;
const OPT_IN_SUBSCRIPTIONS_TTL_MS = 5000;
exports.FAILING_WEBHOOKS_MAX = 10_000;
exports.UNKEPT_EVENTS = ['presence.update', 'session.qr', 'message.receipt'];
const SESSION_STATE_EVENTS = [
    'session.status',
    'session.authenticated',
    'session.disconnected',
    'session.reconnect_loop',
    'session.restriction',
];
class UnrecordedWebhookFailure extends Error {
}
const isLimiterClosed = (error) => error instanceof Error && error.message === 'ConcurrencyLimiter closed';
const isLimiterFull = (error) => error instanceof Error && error.message === 'ConcurrencyLimiter queue full';
const describeOptInStage = ({ sessionId, webhookId }) => webhookId === null ? `session ${sessionId}` : `webhook ${webhookId} of session ${sessionId}`;
const isAbortedBackoff = (error, signal) => signal?.aborted === true && error?.name === 'AbortError';
exports.isAbortedBackoff = isAbortedBackoff;
let WebhookDeliveryService = class WebhookDeliveryService {
    webhookRepository;
    failureRepository;
    configService;
    hookManager;
    outbox;
    lidMappingStore;
    webhookQueue;
    journal;
    pluginLoader;
    logger = (0, logger_service_1.createLogger)('WebhookDelivery');
    queueEnabled;
    dispatchLimiter;
    dispatchMaxQueued;
    failingWebhooks = new Set();
    degradedSessionGates = new Map();
    degradedSessionConcurrency;
    inFlightDeliveries = new Map();
    pendingBookkeeping = new Set();
    locallyPending = new Map();
    optInSubscriptions = new Map();
    optInStages = new Map();
    optInSessionStages = new Map();
    shutdownAbort = new AbortController();
    preflight;
    recovery;
    parkedDispatches = new Map();
    parkSeq = 0;
    ownsSession;
    parkSteps = {
        dispatch: parked => this.dispatchKept(parked),
        released: (parked, reason) => this.releaseKept(parked, reason),
    };
    constructor(webhookRepository, failureRepository, configService, hookManager, outbox, lidMappingStore, webhookQueue, journal, pluginLoader) {
        this.webhookRepository = webhookRepository;
        this.failureRepository = failureRepository;
        this.configService = configService;
        this.hookManager = hookManager;
        this.outbox = outbox;
        this.lidMappingStore = lidMappingStore;
        this.webhookQueue = webhookQueue;
        this.journal = journal;
        this.pluginLoader = pluginLoader;
        this.queueEnabled = configService.get('queue.enabled', false);
        this.preflight = new delivery_preflight_1.DeliveryPreflight(failureRepository, configService, hookManager, this.logger);
        const dispatchConcurrency = this.configService.get('webhook.dispatchConcurrency', 16);
        this.dispatchMaxQueued = this.configService.get('webhook.dispatchMaxQueued', 1000);
        this.dispatchLimiter = new concurrency_limiter_1.ConcurrencyLimiter(dispatchConcurrency, this.dispatchMaxQueued);
        this.degradedSessionConcurrency =
            this.configService.get('webhook.degradedSessionConcurrency') ??
                Math.max(1, Math.floor(dispatchConcurrency / 4));
        this.recovery = new recovery_queue_1.RecoveryQueue({
            ...(0, recovery_queue_1.recoveryQueueOptions)(webhookRepository.manager?.connection?.options?.type === 'postgres', (0, configuration_1.resolveNonNegativeIntEnv)(process.env.WEBHOOK_RECONCILE_GRACE_MS, 60_000)),
            journal,
        });
        if (this.queueEnabled && this.webhookQueue) {
            outbox.onQueuedCopyChanged((deliveryId, data, lost) => this.markJob(deliveryId, lost ? { lost } : { change: data }));
        }
        this.recovery.register('dispatch', {
            encode: record => {
                const parked = record;
                if (SESSION_STATE_EVENTS.includes(parked.event))
                    return undefined;
                const { sessionId: s, event: e, data: d, occurrenceId: o, engineRef: r, only: w, since: t } = parked;
                return { s, e, d, o, r, w, t };
            },
            decode: (key, value) => this.restoreDispatch(key, value),
        });
    }
    restoreDispatch(key, value) {
        const v = value;
        if (typeof v?.s !== 'string' ||
            typeof v.e !== 'string' ||
            typeof v.d !== 'object' ||
            v.d === null ||
            typeof v.o !== 'string' ||
            typeof v.t !== 'number' ||
            SESSION_STATE_EVENTS.includes(v.e)) {
            return undefined;
        }
        const parked = new parked_dispatch_1.ParkedDispatch(key, v.s, v.e, v.d, v.o, v.r ?? null, typeof v.w === 'string' ? v.w : null, v.t, this.parkSteps);
        let session = this.parkedDispatches.get(v.s);
        if (!session)
            this.parkedDispatches.set(v.s, (session = new Set()));
        session.add(parked);
        const seq = Number(key.slice(key.lastIndexOf('#') + 1));
        if (Number.isInteger(seq))
            this.parkSeq = Math.max(this.parkSeq, seq);
        return parked;
    }
    onApplicationBootstrap() {
        const plugins = this.pluginLoader?.whenRestored();
        if (plugins)
            void plugins.then(() => this.recovery.ready());
        else
            this.recovery.ready();
        void this.dropOrphanCopies();
        if (this.queueEnabled && this.webhookQueue) {
            for (const { deliveryId, change, lost } of this.outbox.queuedCopies()) {
                if (lost)
                    this.markJob(deliveryId, { lost });
                else if (change !== undefined)
                    this.markJob(deliveryId, { change });
            }
            this.orphanCheck = setInterval(() => void this.dropOrphanCopies(), ORPHAN_COPY_CHECK_MS);
            this.orphanCheck.unref?.();
        }
    }
    orphanCheck;
    checkingOrphans = false;
    jobMarks = new Map();
    jobMarkRenewal;
    markingJobs;
    markJobsAgain = false;
    jobMarkWarning = { at: -Infinity, held: 0 };
    markJob(deliveryId, mark) {
        const entry = this.jobMarks.get(deliveryId) ?? { held: false, edit: false, changeOwed: false, releaseOwed: false };
        if (mark.held !== undefined) {
            if (entry.held && !mark.held)
                entry.releaseOwed = true;
            entry.held = mark.held;
        }
        if (mark.edit !== undefined)
            entry.edit = mark.edit;
        if (mark.message !== undefined)
            entry.message = mark.message;
        if ('change' in mark) {
            entry.change = mark.change;
            entry.changeOwed = true;
        }
        if (mark.lost) {
            entry.lost = mark.lost;
            entry.changeOwed = true;
        }
        this.jobMarks.set(deliveryId, entry);
        if (!this.jobMarkRenewal) {
            this.jobMarkRenewal = setInterval(() => void this.writeJobMarks(), JOB_HOLD_RENEW_MS);
            this.jobMarkRenewal.unref?.();
        }
        void this.writeJobMarks();
    }
    writeJobMarks() {
        if (this.markingJobs) {
            this.markJobsAgain = true;
            return this.markingJobs;
        }
        this.markingJobs = (async () => {
            do {
                this.markJobsAgain = false;
                for (const [deliveryId, entry] of [...this.jobMarks]) {
                    if (!entry.held && !entry.changeOwed && !entry.releaseOwed) {
                        this.jobMarks.delete(deliveryId);
                        continue;
                    }
                    try {
                        const queue = this.webhookQueue;
                        await (0, redis_connection_1.producerReady)(queue);
                        const redis = await queue.getBackend().client;
                        const lease = (0, job_hold_1.jobHoldKey)(queue, deliveryId);
                        const job = await queue.getJob(deliveryId);
                        const state = job ? await job.getState() : undefined;
                        if (!job || state === 'completed' || state === 'failed') {
                            if (entry.held || entry.releaseOwed)
                                await redis.del(lease);
                            this.jobMarks.delete(deliveryId);
                            continue;
                        }
                        if (entry.changeOwed) {
                            await job.updateData({
                                ...job.data,
                                ...('change' in entry ? { unwrittenChange: entry.change } : {}),
                                ...(entry.lost ? { unwrittenLost: entry.lost } : {}),
                            });
                            entry.changeOwed = false;
                        }
                        if (entry.held)
                            await redis.set(lease, '1', { PX: JOB_HOLD_LEASE_MS });
                        else if (entry.releaseOwed) {
                            await redis.del(lease);
                            entry.releaseOwed = false;
                        }
                        if (!entry.held && !entry.changeOwed && !entry.releaseOwed)
                            this.jobMarks.delete(deliveryId);
                    }
                    catch (error) {
                        this.warnJobMark(deliveryId, error);
                    }
                }
            } while (this.markJobsAgain);
        })().finally(() => {
            this.markingJobs = undefined;
            if (this.jobMarks.size === 0) {
                clearInterval(this.jobMarkRenewal);
                this.jobMarkRenewal = undefined;
            }
        });
        return this.markingJobs;
    }
    warnJobMark(deliveryId, error) {
        const now = Date.now();
        this.jobMarkWarning.held++;
        if (now - this.jobMarkWarning.at < WARN_JOB_MARK_EVERY_MS)
            return;
        this.logger.warn('Could not write what a queued job with no outbox row must say; trying again', {
            deliveryId,
            error: error instanceof Error ? error.message : String(error),
            failures: this.jobMarkWarning.held,
            action: 'webhook_job_mark_failed',
        });
        this.jobMarkWarning.at = now;
        this.jobMarkWarning.held = 0;
    }
    async dropOrphanCopies() {
        if (this.checkingOrphans)
            return;
        this.checkingOrphans = true;
        try {
            await this.dropOrphanCopiesNow();
        }
        finally {
            this.checkingOrphans = false;
        }
    }
    async dropOrphanCopiesNow() {
        for (const { webhookId, idempotencyKey, event, deliveryId } of this.outbox.queuedCopies()) {
            if (!(await this.jobGone(deliveryId)))
                continue;
            this.outbox.forgetUnwritten(webhookId, idempotencyKey, event);
            this.logger.warn('Dropping a kept copy of a delivery whose queued job is gone', {
                webhookId,
                idempotencyKey,
                deliveryId,
                action: 'recovery_journal_orphan',
            });
        }
    }
    async jobGone(deliveryId) {
        if (!this.queueEnabled || !this.webhookQueue)
            return true;
        try {
            const job = await this.webhookQueue.getJob(deliveryId);
            if (!job)
                return true;
            const state = await job.getState();
            return state === 'completed' || state === 'failed';
        }
        catch {
            return false;
        }
    }
    recoveryQueue() {
        return this.recovery;
    }
    setSessionOwnership(owns) {
        this.ownsSession = owns;
    }
    onModuleInit() {
        const drainMs = this.configService.get('webhook.shutdownDrainMs', shutdown_budget_1.DEFAULT_WEBHOOK_SHUTDOWN_DRAIN_MS);
        const deliveryTimeoutMs = this.configService.get('webhook.timeout', 10_000);
        const atDefaults = drainMs === shutdown_budget_1.DEFAULT_WEBHOOK_SHUTDOWN_DRAIN_MS && deliveryTimeoutMs === 10_000;
        if (!atDefaults && Number.isFinite(drainMs) && Number.isFinite(deliveryTimeoutMs) && drainMs < deliveryTimeoutMs) {
            this.logger.warn(`WEBHOOK_SHUTDOWN_DRAIN_MS (${drainMs}ms) is shorter than WEBHOOK_TIMEOUT (${deliveryTimeoutMs}ms) — ` +
                `an in-flight delivery that takes nearly the full timeout will be abandoned at shutdown. ` +
                `Raise WEBHOOK_SHUTDOWN_DRAIN_MS to at least WEBHOOK_TIMEOUT if you want shutdown to wait for deliveries to complete.`);
        }
    }
    async onModuleDestroy() {
        clearInterval(this.orphanCheck);
        clearInterval(this.jobMarkRenewal);
        const drainBudgetMs = Math.max(0, this.configService.get('webhook.shutdownDrainMs', shutdown_budget_1.DEFAULT_WEBHOOK_SHUTDOWN_DRAIN_MS));
        const drainStarted = Date.now();
        await this.recovery.drain(drainBudgetMs, ['dispatch']);
        this.shutdownAbort.abort();
        for (const { stage } of this.optInStages.values())
            stage.close();
        for (const { gate } of this.optInSessionStages.values())
            gate.close();
        for (const gate of this.degradedSessionGates.values())
            gate.close();
        if (!this.queueEnabled) {
            this.dispatchLimiter.close();
        }
        const deadline = drainStarted + drainBudgetMs;
        while (this.dispatchLimiter.activeCount > 0 ||
            this.inFlightDeliveries.size > 0 ||
            this.pendingBookkeeping.size > 0) {
            const remaining = deadline - Date.now();
            if (remaining <= 0)
                break;
            await (0, promises_1.setTimeout)(Math.min(50, remaining));
        }
        this.dispatchLimiter.close();
        for (const lost of this.inFlightDeliveries.values()) {
            this.logger.error('Webhook delivery abandoned during shutdown', undefined, {
                ...lost,
                action: 'webhook_delivery_abandoned_shutdown',
            });
        }
        this.inFlightDeliveries.clear();
    }
    async dispatch(sessionId, event, data, options) {
        if (!wildcard_events_1.WILDCARD_EXCLUDED_EVENTS.includes(event))
            return this.fanOut(sessionId, event, data, null, options?.engineRef);
        const webhookIds = await this.webhooksNamingOptInEvent(sessionId, event);
        if (webhookIds.length === 1)
            return this.dispatchThroughOptInStage(sessionId, event, data, webhookIds[0], 1);
        const settled = await Promise.allSettled(webhookIds.map(webhookId => this.dispatchThroughOptInStage(sessionId, event, data, webhookId, webhookIds.length)));
        const failed = settled.find((result) => result.status === 'rejected');
        if (failed)
            throw failed.reason;
    }
    async dispatchThroughOptInStage(sessionId, event, data, webhookId, named) {
        const key = JSON.stringify([sessionId, webhookId]);
        let sessionStage = this.optInSessionStages.get(sessionId);
        if (!sessionStage) {
            sessionStage = { gate: new concurrency_limiter_1.ConcurrencyLimiter(Math.floor(this.dispatchLimiter.maxCount / 4)), stages: 0 };
            this.optInSessionStages.set(sessionId, sessionStage);
        }
        let entry = this.optInStages.get(key);
        if (!entry) {
            entry = {
                stage: new concurrency_limiter_1.ConcurrencyLimiter(Math.floor(this.dispatchLimiter.maxCount / 4 / named), Math.max(1, Math.floor((this.dispatchMaxQueued * 3) / 4))),
                dropped: 0,
                sessionId,
                webhookId,
            };
            this.optInStages.set(key, entry);
            sessionStage.stages++;
        }
        const sessionGate = sessionStage.gate;
        try {
            await entry.stage.run(() => sessionGate.run(() => this.fanOut(sessionId, event, data, webhookId)));
        }
        catch (error) {
            if (isLimiterFull(error))
                this.noteOptInDrop(event, entry);
            else if (!isLimiterClosed(error))
                throw error;
        }
        finally {
            this.releaseOptInStage(key, entry);
        }
    }
    noteOptInDrop(event, entry) {
        (0, webhook_delivery_metrics_1.incrementWebhookDeliveryFailures)();
        if (entry.dropped++ > 0)
            return;
        const { sessionId, webhookId } = entry;
        this.logger.warn(`Dropping ${event} events of ${describeOptInStage(entry)}: its queue of opt-in events is full`, {
            sessionId,
            webhookId: webhookId ?? undefined,
            event,
            action: 'webhook_opt_in_dropping',
        });
    }
    releaseOptInStage(key, entry) {
        if (entry.stage.activeCount > 0 || entry.stage.queuedCount > 0 || this.optInStages.get(key) !== entry)
            return;
        this.optInStages.delete(key);
        const sessionStage = this.optInSessionStages.get(entry.sessionId);
        if (sessionStage && --sessionStage.stages === 0)
            this.optInSessionStages.delete(entry.sessionId);
        if (entry.dropped === 0)
            return;
        const { sessionId, webhookId } = entry;
        this.logger.warn(`Dropped ${entry.dropped} opt-in events of ${describeOptInStage(entry)} while its queue was full`, {
            sessionId,
            webhookId: webhookId ?? undefined,
            dropped: entry.dropped,
            action: 'webhook_opt_in_dropped',
        });
    }
    async prepareDeliveries(sessionId, event, data, only = null, options) {
        const webhooks = await this.loadActiveWebhooks(sessionId, event, options?.throwOnLookupError === true, options?.onLookupError);
        const matchingWebhooks = await this.filterMatchingWebhooks(only === null ? webhooks : webhooks.filter(webhook => webhook.id === only), event, data);
        if (matchingWebhooks.length === 0)
            return [];
        const baseIdempotencyKey = (0, idempotency_util_1.generateIdempotencyKey)(event, { ...data, sessionId }, options?.occurrenceId ?? (0, node_crypto_1.randomUUID)());
        const baseData = (0, inline_media_1.shedInlineMedia)(data, this.configService.get('webhook.mediaInlineMaxBytes', inline_media_1.DEFAULT_WEBHOOK_MEDIA_INLINE_MAX_BYTES));
        return matchingWebhooks.map(webhook => {
            const deliveryId = (0, idempotency_util_1.generateDeliveryId)();
            const idempotencyKey = `${baseIdempotencyKey}_${webhook.id}`;
            const outboxRow = {
                webhookId: webhook.id,
                sessionId,
                event,
                idempotencyKey,
                deliveryId,
                payload: baseData,
                engineRef: options?.engineRef ?? null,
            };
            return {
                webhook,
                sessionId,
                event,
                baseData,
                deliveryId,
                idempotencyKey,
                outboxRow,
            };
        });
    }
    async openPrepared(prepared, manager) {
        if (prepared.length === 0)
            return [];
        const rows = prepared.map(item => item.outboxRow);
        if (typeof this.outbox.openBatch === 'function') {
            const inserted = await this.outbox.openBatch(rows, manager);
            const insertedKeys = new Set((inserted ?? []).map(row => `${row.webhookId}\u0000${row.idempotencyKey}`));
            const opened = prepared.filter(item => {
                const key = `${item.webhook.id}\u0000${item.idempotencyKey}`;
                if (!insertedKeys.has(key))
                    return false;
                insertedKeys.delete(key);
                return true;
            });
            for (const item of prepared)
                if (!opened.includes(item))
                    item.storedHash = null;
            if (inserted === null) {
                this.outbox.holdUnwritten(rows);
                for (const item of prepared)
                    item.storedHash = undefined;
                return null;
            }
            return opened;
        }
        if (manager) {
            throw new Error('WebhookOutboxService.openBatch is required for transactional outbox writes');
        }
        await Promise.all(rows.map(row => this.outbox.open(row)));
        return [...prepared];
    }
    async reconcilePrepared(committed, sessionId, event, finalData, owned, openNew = true, engineRef) {
        const keyOf = (item) => `${item.webhook.id}\u0000${item.idempotencyKey}`;
        const ownedKeys = owned ? new Set(owned.map(keyOf)) : null;
        const isOwned = (item) => ownedKeys === null || ownedKeys.has(keyOf(item));
        let fresh;
        try {
            fresh = await this.prepareDeliveries(sessionId, event, finalData, null, { throwOnLookupError: true, engineRef });
        }
        catch (error) {
            this.logger.warn(`Could not reload webhooks while reconciling ${event} for session ${sessionId}; preserving committed outbox rows`, { sessionId, event, error: String(error) });
            if (committed.length === 0)
                return [];
            const baseData = (0, inline_media_1.shedInlineMedia)(finalData, this.configService.get('webhook.mediaInlineMaxBytes', inline_media_1.DEFAULT_WEBHOOK_MEDIA_INLINE_MAX_BYTES));
            const preserved = committed.map(prev => ({
                ...prev,
                baseData,
                outboxRow: { ...prev.outboxRow, payload: baseData },
            }));
            if (typeof this.outbox.updatePendingPayload === 'function') {
                await Promise.all(preserved.map((item, i) => this.rewriteCommitted(item, committed[i], isOwned(committed[i]))));
            }
            return preserved;
        }
        const committedByKey = new Map(committed.map(item => [keyOf(item), item]));
        const freshByKey = new Map(fresh.map(item => [keyOf(item), item]));
        const removed = [];
        for (const [key, prev] of committedByKey) {
            if (!freshByKey.has(key) && isOwned(prev))
                removed.push(prev);
        }
        const updated = [];
        const added = [];
        for (const [key, next] of freshByKey) {
            const prev = committedByKey.get(key);
            if (prev) {
                updated.push({
                    ...next,
                    deliveryId: prev.deliveryId,
                    outboxRow: { ...next.outboxRow, deliveryId: prev.deliveryId },
                });
            }
            else {
                added.push(next);
            }
        }
        if (removed.length > 0) {
            await Promise.all(removed.map(item => this.outbox.close(item.webhook.id, item.idempotencyKey, 'dispatched', item.event)));
        }
        if (updated.length > 0 && typeof this.outbox.updatePendingPayload === 'function') {
            await Promise.all(updated.map(item => {
                const prev = committedByKey.get(keyOf(item));
                return this.rewriteCommitted(item, prev, isOwned(prev));
            }));
        }
        if (!openNew)
            return updated;
        if (added.length > 0) {
            await this.openPrepared(added);
        }
        return [...updated, ...added];
    }
    async rewriteCommitted(item, prev, owned) {
        if (!owned) {
            item.storedHash = null;
            return;
        }
        const rewritten = await this.outbox.updatePendingPayload(item.webhook.id, item.idempotencyKey, item.baseData);
        item.storedHash = rewritten ? undefined : prev.storedHash === undefined ? (0, deliver_once_1.dataHash)(prev.baseData) : prev.storedHash;
    }
    async dispatchPrepared(prepared) {
        if (prepared.length === 0)
            return;
        await Promise.allSettled(prepared.map(async (item) => {
            const { webhook, deliveryId, idempotencyKey, sessionId, event, baseData, storedHash, onUnrecorded } = item;
            const ctx = { sessionId, event, baseData, storedHash, onUnrecorded };
            const events = this.locallyPending.get(idempotencyKey) ?? new Map();
            this.locallyPending.set(idempotencyKey, events.set(event, (events.get(event) ?? 0) + 1));
            try {
                await this.runLimited(webhook, deliveryId, idempotencyKey, ctx);
            }
            finally {
                const left = (events.get(event) ?? 1) - 1;
                if (left > 0)
                    events.set(event, left);
                else {
                    events.delete(event);
                    if (events.size === 0)
                        this.locallyPending.delete(idempotencyKey);
                    this.outbox.forgetUnqueued(webhook.id, idempotencyKey, event);
                }
            }
        }));
    }
    async cancelPrepared(prepared) {
        if (prepared.length === 0)
            return;
        await Promise.all(prepared.map(item => this.outbox.close(item.webhook.id, item.idempotencyKey, 'dispatched', item.event)));
    }
    closePendingForMessage(sessionId, waMessageId, shouldApply) {
        return this.changeCopiesQuietly(sessionId, waMessageId, { kind: 'close' }, shouldApply);
    }
    redactPendingForMessage(sessionId, waMessageId, shouldApply) {
        return this.changeCopiesQuietly(sessionId, waMessageId, { kind: 'redact' }, shouldApply);
    }
    rewritePendingForMessage(sessionId, waMessageId, body, shouldApply) {
        return this.changeCopiesQuietly(sessionId, waMessageId, { kind: 'rewrite', body }, shouldApply);
    }
    async changeMessageCopies(sessionId, waMessageId, change, shouldApply) {
        if (!waMessageId)
            return;
        const passes = change.kind === 'rewrite' ? this.webhookStillTakes() : undefined;
        await this.changeKeptDispatches(sessionId, waMessageId, change, shouldApply);
        await this.outbox.changeUnwrittenForMessage(sessionId, waMessageId, change, shouldApply, passes);
        await this.outbox.changeOpenForMessage(sessionId, waMessageId, change, shouldApply, passes);
        const { pattern, keyFor } = (0, webhook_outbox_service_1.messageDeliveryKeys)(sessionId, waMessageId);
        const rows = await this.failureRepository
            .createQueryBuilder('f')
            .select(['f.id', 'f.webhookId', 'f.idempotencyKey', 'f.event'])
            .addSelect('f.payload')
            .where('f.sessionId = :sessionId', { sessionId })
            .andWhere('f.event IN (:...events)', { events: webhook_outbox_service_1.MESSAGE_DELIVERY_EVENTS })
            .andWhere('f.payload IS NOT NULL')
            .andWhere("f.idempotencyKey LIKE :pattern ESCAPE '\\'", { pattern })
            .getMany();
        const kept = rows.filter(row => row.payload && row.idempotencyKey === keyFor(row.webhookId));
        const engineRefs = shouldApply && kept.length ? await this.outbox.engineRefsFor(kept) : new Map();
        for (const row of kept) {
            if (!row.payload)
                continue;
            const engineRef = engineRefs.get(`${row.webhookId}\u0000${row.idempotencyKey}`);
            if (shouldApply && !(await shouldApply(row.payload, engineRef)))
                continue;
            const payload = (0, webhook_outbox_service_1.changedMessagePayload)(row.payload, change);
            await this.failureRepository.update({ id: row.id }, {
                payload: payload && passes && !(await passes(row, payload)) ? null : payload,
            });
        }
        if (change.kind !== 'rewrite')
            await this.dropKeptEditCopies(sessionId, waMessageId, shouldApply);
    }
    async dropKeptEditCopies(sessionId, waMessageId, shouldApply) {
        const rows = await this.failureRepository
            .createQueryBuilder('f')
            .select(['f.id', 'f.webhookId', 'f.idempotencyKey'])
            .addSelect('f.payload')
            .where('f.sessionId = :sessionId', { sessionId })
            .andWhere('f.event IN (:...events)', { events: webhook_outbox_service_1.MESSAGE_CHANGE_EVENTS })
            .andWhere('f.payload IS NOT NULL')
            .andWhere("f.idempotencyKey LIKE :pattern ESCAPE '\\'", { pattern: (0, webhook_outbox_service_1.messageEditKeys)(sessionId, waMessageId) })
            .getMany();
        const kept = rows.filter(row => row.payload?.messageId === waMessageId);
        const engineRefs = shouldApply && kept.length ? await this.outbox.engineRefsFor(kept) : new Map();
        for (const row of kept) {
            const engineRef = engineRefs.get(`${row.webhookId}\u0000${row.idempotencyKey}`);
            if (shouldApply && !(await shouldApply(row.payload, engineRef)))
                continue;
            await this.failureRepository.update({ id: row.id }, {
                payload: null,
            });
        }
    }
    webhookStillTakes() {
        const webhooks = new Map();
        return async ({ webhookId, event }, payload) => {
            if (!webhooks.has(webhookId))
                webhooks.set(webhookId, this.webhookRepository.findOne({ where: { id: webhookId } }));
            const webhook = await webhooks.get(webhookId);
            return !webhook || (await this.filterMatchingWebhooks([webhook], event, payload)).length > 0;
        };
    }
    changeCopiesQuietly(sessionId, waMessageId, change, shouldApply) {
        return this.changeMessageCopies(sessionId, waMessageId, change, shouldApply).catch((error) => this.logger.warn(`Could not change the delivery copies of message ${waMessageId}: ${String(error)}`));
    }
    async fanOut(sessionId, event, data, only, engineRef) {
        const kept = !exports.UNKEPT_EVENTS.includes(event);
        if (kept && this.parkedDispatches.get(sessionId)?.size) {
            this.keepDispatch(sessionId, event, data, only, engineRef ?? null, (0, node_crypto_1.randomUUID)());
            return;
        }
        const occurrenceId = (0, node_crypto_1.randomUUID)();
        let lookupFailed = false;
        const prepared = await this.prepareDeliveries(sessionId, event, data, only, {
            engineRef,
            occurrenceId,
            onLookupError: () => (lookupFailed = true),
        });
        if (lookupFailed) {
            if (kept)
                this.keepDispatch(sessionId, event, data, only, engineRef ?? null, occurrenceId);
            else
                this.noteUnkept(sessionId, event);
            return;
        }
        data = prepared[0]?.baseData ?? data;
        if (prepared.length === 0)
            return;
        const opened = await this.openPrepared(prepared);
        if (opened === null && kept) {
            for (const item of prepared) {
                item.onUnrecorded = () => {
                    const copy = this.outbox.unwrittenCopy(item.webhook.id, item.idempotencyKey, item.event);
                    this.outbox.forgetUnwritten(item.webhook.id, item.idempotencyKey, item.event);
                    if (copy === null)
                        return;
                    this.keepDispatch(sessionId, event, copy ?? item.baseData, item.webhook.id, engineRef ?? null, occurrenceId);
                };
            }
        }
        await this.dispatchPrepared(prepared);
    }
    keepDispatch(sessionId, event, data, only, engineRef, occurrenceId) {
        const parked = new parked_dispatch_1.ParkedDispatch(`${sessionId}#${++this.parkSeq}`, sessionId, event, (0, inline_media_1.shedInlineMedia)(data, this.configService.get('webhook.mediaInlineMaxBytes', inline_media_1.DEFAULT_WEBHOOK_MEDIA_INLINE_MAX_BYTES)), occurrenceId, engineRef, only, Date.now(), this.parkSteps);
        let session = this.parkedDispatches.get(sessionId);
        if (!session) {
            this.parkedDispatches.set(sessionId, (session = new Set()));
            this.logger.warn('Keeping the webhook events the database refused, to dispatch them once it answers', {
                sessionId,
                event,
                action: 'webhook_dispatch_parked',
            });
        }
        session.add(parked);
        this.recovery.park(parked.key, parked);
    }
    async dispatchKept(parked) {
        const { sessionId, event, data, only, engineRef, occurrenceId } = parked;
        if (SESSION_STATE_EVENTS.includes(event) && this.ownsSession && !this.ownsSession(sessionId)) {
            this.noteDropped(sessionId, event, 'ownership');
            return;
        }
        const prepared = await this.prepareDeliveries(sessionId, event, data, only, {
            engineRef,
            occurrenceId,
            throwOnLookupError: true,
        });
        if ((await this.openPrepared(prepared, this.webhookRepository.manager)) === null) {
            for (const item of prepared)
                this.outbox.forgetUnwritten(item.webhook.id, item.idempotencyKey, item.event);
            throw new Error('The outbox rows of a kept webhook event could not be written');
        }
        void this.dispatchPrepared(prepared);
    }
    releaseKept(parked, reason) {
        const session = this.parkedDispatches.get(parked.sessionId);
        session?.delete(parked);
        if (session?.size === 0)
            this.parkedDispatches.delete(parked.sessionId);
        if (reason)
            this.noteDropped(parked.sessionId, parked.event, reason);
    }
    noteUnkept(sessionId, event) {
        this.noteDropped(sessionId, event, 'not kept');
    }
    noteDropped(sessionId, event, reason) {
        const meta = { sessionId, event, reason, action: 'webhook_dispatch_dropped' };
        if (reason === 'ownership') {
            this.logger.warn('Dropping a kept state event of a session this node no longer owns', meta);
            return;
        }
        (0, webhook_delivery_metrics_1.incrementWebhookDeliveryFailures)();
        this.logger.error('A webhook event the database refused was dropped', undefined, meta);
    }
    async changeKeptDispatches(sessionId, waMessageId, change, shouldApply) {
        for (const parked of [...(this.parkedDispatches.get(sessionId) ?? [])]) {
            const edit = webhook_outbox_service_1.MESSAGE_CHANGE_EVENTS.includes(parked.event) && parked.data.messageId === waMessageId;
            if (!(edit && change.kind !== 'rewrite')) {
                if (!webhook_outbox_service_1.MESSAGE_DELIVERY_EVENTS.includes(parked.event) || parked.data.id !== waMessageId)
                    continue;
            }
            if (shouldApply && !(await shouldApply(parked.data, parked.engineRef)))
                continue;
            const data = edit ? null : (0, webhook_outbox_service_1.changedMessagePayload)(parked.data, change);
            if (!data) {
                this.recovery.settle('dispatch', parked.key);
                continue;
            }
            parked.data = data;
            parked.measure();
            this.recovery.remeasure('dispatch', parked.key);
        }
    }
    invalidateOptInSubscriptions(sessionId) {
        this.optInSubscriptions.delete(sessionId);
    }
    forgetWebhook(webhookId) {
        this.failingWebhooks.delete(webhookId);
    }
    async webhooksNamingOptInEvent(sessionId, event) {
        const now = Date.now();
        let entry = this.optInSubscriptions.get(sessionId);
        if (!entry || entry.expiresAt <= now) {
            const created = {
                named: this.webhookRepository
                    .find({ select: { id: true, events: true }, where: { sessionId, active: true } })
                    .then(rows => {
                    const named = new Map();
                    for (const row of rows) {
                        if (!Array.isArray(row.events))
                            continue;
                        for (const e of new Set(row.events)) {
                            if (!wildcard_events_1.WILDCARD_EXCLUDED_EVENTS.includes(e))
                                continue;
                            const ids = named.get(e);
                            if (ids)
                                ids.push(row.id);
                            else
                                named.set(e, [row.id]);
                        }
                    }
                    return named;
                }),
                expiresAt: now + OPT_IN_SUBSCRIPTIONS_TTL_MS,
            };
            created.named.catch(() => {
                if (this.optInSubscriptions.get(sessionId) === created)
                    this.optInSubscriptions.delete(sessionId);
            });
            this.optInSubscriptions.set(sessionId, created);
            entry = created;
        }
        try {
            return [...((await entry.named).get(event) ?? [])];
        }
        catch {
            return [null];
        }
    }
    async loadActiveWebhooks(sessionId, event, throwOnError = false, onError) {
        try {
            return await this.webhookRepository.find({
                where: { sessionId, active: true },
            });
        }
        catch (error) {
            this.logger.error(`Webhook dispatch lookup failed for ${event}`, String(error), {
                sessionId,
                action: 'webhook_dispatch_lookup_failed',
            });
            if (throwOnError)
                throw error;
            onError?.();
            return [];
        }
    }
    async filterMatchingWebhooks(webhooks, event, data) {
        const subscribed = webhooks.filter(w => Array.isArray(w.events) && (0, wildcard_events_1.subscriptionCoversEvent)(w.events, event));
        const resolveLid = await (0, filter_evaluator_1.prepareFilterLidResolver)(subscribed.map(w => w.filters), event, data, this.lidMappingStore ? lids => this.lidMappingStore.phonesForLidsPersisted(lids) : undefined);
        const matching = subscribed.filter(w => {
            try {
                const filters = w.filters;
                if (filters != null &&
                    (typeof filters !== 'object' ||
                        Array.isArray(filters) ||
                        (w.filters?.conditions != null && !Array.isArray(w.filters.conditions)))) {
                    throw new TypeError('filters must be an object with a conditions array');
                }
                return (0, filter_evaluator_1.evaluateFilters)(w.filters, event, data, resolveLid);
            }
            catch (error) {
                this.logger.warn('Skipping webhook with malformed filters', {
                    webhookId: w.id,
                    event,
                    error: String(error),
                    action: 'webhook_filters_invalid',
                });
                return false;
            }
        });
        if (matching.length < subscribed.length) {
            this.logger.debug('Webhook filters suppressed a delivery', {
                action: 'webhook_filter_suppressed',
                event,
                subscribed: subscribed.length,
                suppressed: subscribed.length - matching.length,
                payloadFields: Object.keys(data).sort().join(','),
            });
        }
        return matching;
    }
    async deliverOne(webhook, deliveryId, idempotencyKey, ctx) {
        const preflight = await this.preflight.preflightDelivery(webhook, deliveryId, idempotencyKey, ctx);
        if (preflight === 'unrecorded')
            return 'unrecorded';
        if (preflight === 'cancelled') {
            return 'cancelled';
        }
        if (!preflight) {
            return 'failed';
        }
        const { finalPayload, body } = preflight;
        if (!ctx.singleAttempt && this.queueEnabled && this.webhookQueue) {
            return this.enqueueWithFallback(webhook, finalPayload, body, deliveryId, idempotencyKey, ctx);
        }
        return this.deliverDirect(webhook, finalPayload, body, deliveryId, ctx);
    }
    async enqueueWithFallback(webhook, finalPayload, body, deliveryId, idempotencyKey, ctx) {
        const { sessionId, event } = ctx;
        let markedQueued = false;
        try {
            const jobData = {
                webhookId: webhook.id,
                url: webhook.url,
                event,
                payload: finalPayload,
                attempt: 1,
                maxRetries: webhook.retryCount,
                ...(this.keepsFailurePayload() ? { replayData: ctx.baseData } : {}),
                ...this.heldHash(ctx),
                ...(webhook_outbox_service_1.MESSAGE_CHANGE_EVENTS.includes(event) && typeof ctx.baseData.messageId === 'string'
                    ? { messageId: ctx.baseData.messageId }
                    : {}),
                ...((webhook_outbox_service_1.MESSAGE_DELIVERY_EVENTS.includes(event) || webhook_outbox_service_1.MESSAGE_CHANGE_EVENTS.includes(event)) &&
                    this.outbox.hasUnwritten(webhook.id, idempotencyKey, event)
                    ? { unwritten: ctx.baseData }
                    : {}),
            };
            await (0, redis_connection_1.producerReady)(this.webhookQueue);
            await this.outbox.markQueued(webhook.id, idempotencyKey, deliveryId);
            markedQueued = true;
            await this.webhookQueue.add(`webhook-${webhook.id}`, jobData, {
                jobId: deliveryId,
                attempts: webhook.retryCount,
                backoff: {
                    type: 'exponential',
                    delay: this.configService.get('webhook.retryDelay', 5000),
                },
            });
            const queued = this.outbox.queuedUnwritten(webhook.id, idempotencyKey, deliveryId, event);
            if (queued?.messageId) {
                this.holdJobs(queued.sessionId, queued.messageId, this.outbox.messageHold(queued.sessionId, queued.messageId));
            }
            await this.hookManager.execute('webhook:queued', { sessionId, event, webhookId: webhook.id, deliveryId }, { sessionId, source: 'WebhookService' });
            this.logger.debug(`Webhook job queued for ${webhook.id}`, {
                webhookId: webhook.id,
                event,
                idempotencyKey,
                deliveryId,
                action: 'webhook_queued',
            });
        }
        catch (error) {
            if (markedQueued)
                await this.outbox.markPending(webhook.id, idempotencyKey, deliveryId);
            ctx.signal?.throwIfAborted();
            this.shutdownAbort.signal.throwIfAborted();
            await this.hookManager.execute('webhook:error', { sessionId, event, webhookId: webhook.id, error: `Queue failed: ${String(error)}` }, { sessionId, source: 'WebhookService' });
            this.logger.error(`Failed to queue webhook ${webhook.id}`, String(error), {
                webhookId: webhook.id,
                action: 'webhook_queue_failed',
            });
            ctx.signal?.throwIfAborted();
            this.shutdownAbort.signal.throwIfAborted();
            try {
                if (!(await this.deliverWebhook(webhook, finalPayload, body, this.directOptions(ctx))))
                    return 'cancelled';
                await this.hookManager.execute('webhook:delivered', { sessionId, event, webhookId: webhook.id, deliveryId, fallback: 'queue_failed' }, { sessionId, source: 'WebhookService' });
                await this.hookManager.execute('webhook:after', { sessionId, event, webhookId: webhook.id, success: true, fallback: 'queue_failed' }, { sessionId, source: 'WebhookService' });
            }
            catch (fallbackError) {
                if (isLimiterClosed(fallbackError) ||
                    (0, exports.isAbortedBackoff)(fallbackError, ctx.signal) ||
                    (0, exports.isAbortedBackoff)(fallbackError, this.shutdownAbort.signal)) {
                    throw fallbackError;
                }
                await this.hookManager.execute('webhook:error', {
                    sessionId,
                    event,
                    webhookId: webhook.id,
                    error: `Queue fallback delivery failed: ${(0, ssrf_guard_1.redactSsrfError)(fallbackError, this.logger, 'webhook fallback delivery')}`,
                }, { sessionId, source: 'WebhookService' });
                this.logger.error(`Queue fallback delivery failed for webhook ${webhook.id}`, String(fallbackError), {
                    webhookId: webhook.id,
                    action: 'webhook_queue_fallback_failed',
                });
                return fallbackError instanceof UnrecordedWebhookFailure ? 'unrecorded' : 'failed';
            }
            return 'delivered';
        }
        return 'enqueued';
    }
    heldHash(ctx) {
        const baseHash = ctx.storedHash === undefined ? (0, deliver_once_1.dataHash)(ctx.baseData) : ctx.storedHash;
        return baseHash ? { baseHash } : {};
    }
    async deliverDirect(webhook, finalPayload, body, deliveryId, ctx) {
        const { sessionId, event } = ctx;
        try {
            if (!(await this.deliverWebhook(webhook, finalPayload, body, this.directOptions(ctx))))
                return 'cancelled';
            await this.hookManager.execute('webhook:delivered', { sessionId, event, webhookId: webhook.id, deliveryId }, { sessionId, source: 'WebhookService' });
            await this.hookManager.execute('webhook:after', { sessionId, event, webhookId: webhook.id, success: true }, { sessionId, source: 'WebhookService' });
        }
        catch (error) {
            if (isLimiterClosed(error) ||
                (0, exports.isAbortedBackoff)(error, ctx.signal) ||
                (0, exports.isAbortedBackoff)(error, this.shutdownAbort.signal)) {
                throw error;
            }
            await this.hookManager.execute('webhook:error', { sessionId, event, webhookId: webhook.id, error: (0, ssrf_guard_1.redactSsrfError)(error, this.logger, 'webhook delivery') }, { sessionId, source: 'WebhookService' });
            this.logger.error(`Failed to deliver webhook ${webhook.id}`, String(error), {
                webhookId: webhook.id,
                action: 'webhook_delivery_failed',
            });
            return error instanceof UnrecordedWebhookFailure ? 'unrecorded' : 'failed';
        }
        return 'delivered';
    }
    isLocallyPending(idempotencyKey) {
        return this.locallyPending.has(idempotencyKey);
    }
    holdMessage(sessionId, waMessageId, held) {
        this.outbox.holdMessage(sessionId, waMessageId, held);
        if (this.queueEnabled && this.webhookQueue)
            this.holdJobs(sessionId, waMessageId, held);
    }
    holdJobs(sessionId, waMessageId, hold) {
        const message = `${sessionId}\u0000${waMessageId}`;
        const holds = (edit) => (edit ? hold === 'revoke' : Boolean(hold));
        const queued = this.outbox.queuedCopiesOf(sessionId, waMessageId);
        for (const [deliveryId, edit] of queued) {
            if ((this.jobMarks.get(deliveryId)?.held ?? false) !== holds(edit)) {
                this.markJob(deliveryId, { held: holds(edit), edit, message });
            }
        }
        for (const [deliveryId, entry] of this.jobMarks) {
            if (entry.message === message && entry.held && !holds(entry.edit) && !queued.some(([id]) => id === deliveryId)) {
                this.markJob(deliveryId, { held: false });
            }
        }
    }
    isMessageHeld(idempotencyKey, webhookId, delivery) {
        return this.outbox.isMessageHeld(idempotencyKey, webhookId, delivery);
    }
    gateFailingReceiver(webhook, sessionId, run) {
        if (this.queueEnabled || !this.failingWebhooks.has(webhook.id))
            return run(false);
        let gate = this.degradedSessionGates.get(sessionId);
        if (!gate) {
            gate = new concurrency_limiter_1.ConcurrencyLimiter(this.degradedSessionConcurrency, Math.max(1, Math.floor(this.dispatchMaxQueued / 4)));
            this.degradedSessionGates.set(sessionId, gate);
        }
        if (gate.activeCount >= this.degradedSessionConcurrency && this.parkedDeliveries() >= this.dispatchMaxQueued) {
            return Promise.reject(new Error('ConcurrencyLimiter queue full'));
        }
        const current = gate;
        return current
            .run(() => run(true))
            .finally(() => {
            if (current.activeCount === 0 &&
                current.queuedCount === 0 &&
                this.degradedSessionGates.get(sessionId) === current) {
                this.degradedSessionGates.delete(sessionId);
            }
        });
    }
    parkedDeliveries() {
        let parked = this.dispatchLimiter.queuedCount - this.dispatchLimiter.reacquiringCount;
        for (const gate of this.degradedSessionGates.values())
            parked += gate.queuedCount;
        return parked;
    }
    async runLimited(webhook, deliveryId, idempotencyKey, ctx) {
        const { sessionId, event } = ctx;
        const overBudget = this.inFlightDeliveries.size + this.parkedDeliveries() >= this.dispatchLimiter.maxCount + this.dispatchMaxQueued;
        let parked = false;
        const admitted = overBudget
            ? Promise.reject(new Error('ConcurrencyLimiter queue full'))
            : this.gateFailingReceiver(webhook, sessionId, gated => this.dispatchLimiter.run(async (yieldSlot) => {
                const waited = parked;
                let target = webhook;
                if (gated) {
                    let row = webhook;
                    try {
                        row = await this.webhookRepository.findOne({ where: { id: webhook.id } });
                    }
                    catch (error) {
                        this.logger.warn('Could not re-read parked webhook; delivering with the dispatch-time row', {
                            webhookId: webhook.id,
                            event,
                            deliveryId,
                            idempotencyKey,
                            error: error instanceof Error ? error.message : String(error),
                            action: 'webhook_stale_check_failed',
                        });
                    }
                    if (!(0, deliver_once_1.isDeliverableWebhook)(row, event)) {
                        this.logger.warn('Skipping parked webhook delivery: webhook removed, disabled or unsubscribed', {
                            webhookId: webhook.id,
                            event,
                            deliveryId,
                            idempotencyKey,
                            action: 'webhook_skipped_stale',
                        });
                        this.failingWebhooks.delete(webhook.id);
                        await this.outbox.close(webhook.id, idempotencyKey, 'dispatched', event);
                        return;
                    }
                    target = row;
                }
                this.inFlightDeliveries.set(deliveryId, {
                    webhookId: webhook.id,
                    sessionId,
                    event,
                    idempotencyKey,
                    url: target.url,
                });
                try {
                    let occurrence = ctx;
                    if (waited || this.isMessageHeld(idempotencyKey, webhook.id, { ...ctx, data: ctx.baseData })) {
                        let changed = await this.messageChange(webhook.id, idempotencyKey, ctx);
                        while (changed !== null &&
                            this.isMessageHeld(idempotencyKey, webhook.id, { ...ctx, data: ctx.baseData })) {
                            const delay = this.configService.get('webhook.retryDelay', 5000);
                            await yieldSlot(() => (0, promises_1.setTimeout)(delay, undefined, { signal: this.shutdownAbort.signal }));
                            changed = await this.messageChange(webhook.id, idempotencyKey, ctx);
                        }
                        if (changed === null) {
                            this.logSkippedRetracted(webhook.id, event, deliveryId, idempotencyKey);
                            this.outbox.forgetUnwritten(webhook.id, idempotencyKey, event);
                            return;
                        }
                        if (changed === 'lost')
                            occurrence = { ...ctx, copyLost: true };
                        else if (changed && changed !== 'unread') {
                            occurrence = { ...ctx, baseData: changed, storedHash: undefined };
                        }
                    }
                    const outcome = await this.deliverOne(target, deliveryId, idempotencyKey, { ...occurrence, yieldSlot });
                    if (outcome !== 'unrecorded' && outcome !== 'enqueued')
                        await this.outbox.close(webhook.id, idempotencyKey, 'dispatched', event);
                    if (outcome === 'unrecorded')
                        ctx.onUnrecorded?.();
                }
                finally {
                    this.inFlightDeliveries.delete(deliveryId);
                }
            }));
        parked = true;
        await admitted.catch(async (error) => {
            if (error instanceof Error && error.message === 'ConcurrencyLimiter queue full') {
                await this.preflight.recordUndelivered(webhook, deliveryId, idempotencyKey, error, 'webhook_dispatch_capacity_exceeded', ctx);
                return;
            }
            if (isLimiterClosed(error) || (0, exports.isAbortedBackoff)(error, this.shutdownAbort.signal)) {
                const record = this.preflight.recordUndelivered(webhook, deliveryId, idempotencyKey, error, 'webhook_dispatch_shutdown', ctx);
                this.pendingBookkeeping.add(record);
                try {
                    await record;
                }
                finally {
                    this.pendingBookkeeping.delete(record);
                }
                return;
            }
            throw error;
        });
    }
    async redeliver(webhook, sessionId, event, idempotencyKey, data, options = {}) {
        const deliveryId = (0, idempotency_util_1.generateDeliveryId)();
        try {
            const outcome = await this.deliverOne(webhook, deliveryId, idempotencyKey, {
                sessionId,
                event,
                baseData: data,
                singleAttempt: options.singleAttempt,
                oneDirectAttempt: options.oneDirectAttempt,
                fromKeptCopy: options.fromKeptCopy,
                signal: options.signal,
            });
            if (outcome === 'delivered')
                await this.outbox.close(webhook.id, idempotencyKey, 'dispatched', event);
            return outcome;
        }
        catch (error) {
            if (!options.signal?.aborted && (0, exports.isAbortedBackoff)(error, this.shutdownAbort.signal)) {
                return 'unrecorded';
            }
            throw error;
        }
    }
    async isQueueJobPending(deliveryId) {
        if (!this.webhookQueue)
            return false;
        try {
            await (0, redis_connection_1.producerReady)(this.webhookQueue);
            const job = await this.webhookQueue.getJob(deliveryId);
            if (!job)
                return false;
            return !['completed', 'failed', 'unknown'].includes(await job.getState());
        }
        catch (error) {
            this.logger.warn('Could not inspect queued webhook delivery', { deliveryId, error: String(error) });
            return true;
        }
    }
    async hasQueueJobCompleted(deliveryId) {
        if (!this.webhookQueue)
            return false;
        try {
            await (0, redis_connection_1.producerReady)(this.webhookQueue);
            const job = await this.webhookQueue.getJob(deliveryId);
            return job ? (await job.getState()) === 'completed' : false;
        }
        catch (error) {
            this.logger.warn('Could not inspect queued webhook delivery', { deliveryId, error: String(error) });
            return false;
        }
    }
    async recordReplayExhaustion(row, url) {
        const existing = await this.failureRepository.count({
            where: { webhookId: row.webhookId, idempotencyKey: row.idempotencyKey, attempts: (0, typeorm_2.MoreThan)(0) },
        });
        if (existing > 0) {
            if (this.keepsFailurePayload()) {
                try {
                    await this.failureRepository.update({
                        webhookId: row.webhookId,
                        idempotencyKey: row.idempotencyKey,
                        attempts: (0, typeorm_2.MoreThan)(0),
                        payload: (0, typeorm_2.IsNull)(),
                        createdAt: (0, typeorm_2.MoreThan)(new Date(Date.now() - this.payloadRetentionHours() * 60 * 60 * 1000)),
                    }, { payload: row.payload });
                }
                catch (error) {
                    this.logger.error('Failed to retain webhook replay payload', error instanceof Error ? error.message : String(error));
                    return false;
                }
            }
            return true;
        }
        const unsent = await this.failureRepository.findOne({
            where: { webhookId: row.webhookId, idempotencyKey: row.idempotencyKey, attempts: 0 },
            select: { id: true, lastError: true },
        });
        const recorded = await (0, record_delivery_failure_1.recordWebhookDeliveryFailure)(this.failureRepository, this.logger, {
            webhookId: row.webhookId,
            sessionId: row.sessionId,
            event: row.event,
            url,
            idempotencyKey: row.idempotencyKey,
            attempts: Math.max(1, row.attempts),
            lastError: unsent?.lastError
                ? `Webhook replay budget exhausted; last error: ${unsent.lastError}`
                : 'Webhook replay budget exhausted',
            ...(this.keepsFailurePayload()
                ? { payload: row.payload, payloadRetentionHours: this.payloadRetentionHours() }
                : {}),
        });
        if (recorded === true)
            (0, webhook_delivery_metrics_1.incrementWebhookDeliveryFailures)();
        return recorded !== null;
    }
    keepsFailurePayload() {
        return this.payloadRetentionHours() > 0;
    }
    payloadRetentionHours() {
        return this.configService.get('webhook.failurePayloadRetentionHours', 0);
    }
    directOptions(ctx) {
        return {
            yieldSlot: ctx.yieldSlot,
            baseData: ctx.fromKeptCopy ? undefined : ctx.baseData,
            storedHash: ctx.storedHash,
            replayData: this.keepsFailurePayload() ? ctx.baseData : undefined,
            singleAttempt: ctx.singleAttempt || ctx.oneDirectAttempt,
            signal: ctx.signal,
            copyLost: ctx.copyLost,
        };
    }
    async messageChange(webhookId, idempotencyKey, held) {
        try {
            const row = await this.outbox.currentMessagePayload(webhookId, idempotencyKey, held.event);
            if (row === 'lost')
                return row;
            return (0, deliver_once_1.changedData)(row, held.storedHash === undefined ? (0, deliver_once_1.dataHash)(held.baseData) : held.storedHash);
        }
        catch (error) {
            if (this.isMessageHeld(idempotencyKey, webhookId, { ...held, data: held.baseData }))
                return 'unread';
            this.logger.warn('Could not read the outbox row of a message delivery; sending what it holds', {
                webhookId,
                idempotencyKey,
                error: error instanceof Error ? error.message : String(error),
                action: 'webhook_outbox_check_failed',
            });
            return 'unread';
        }
    }
    logSkippedRetracted(webhookId, event, deliveryId, idempotencyKey) {
        this.logger.warn('Skipping webhook delivery: its outbox row was closed (message taken back or delivered)', {
            webhookId,
            event,
            deliveryId,
            idempotencyKey,
            action: 'webhook_skipped_retracted',
        });
    }
    async deliverWebhook(webhook, payload, body, options = {}) {
        const yieldSlot = options.yieldSlot ?? ((fn) => fn());
        const delay = this.configService.get('webhook.retryDelay', 5000);
        const backoffSignal = options.signal
            ? AbortSignal.any([this.shutdownAbort.signal, options.signal])
            : this.shutdownAbort.signal;
        let current = webhook;
        let { baseData, storedHash, replayData } = options;
        for (let attempt = 1;; attempt++) {
            if (attempt === 1 && options.copyLost)
                throw await this.lostCopyFailure(current, payload, attempt, replayData);
            if (attempt > 1 && baseData) {
                const changed = await this.messageChange(webhook.id, payload.idempotencyKey, {
                    sessionId: payload.sessionId,
                    event: payload.event,
                    baseData,
                    storedHash,
                });
                if (changed === null) {
                    this.logSkippedRetracted(webhook.id, payload.event, payload.deliveryId, payload.idempotencyKey);
                    return false;
                }
                if (this.isMessageHeld(payload.idempotencyKey, webhook.id, {
                    sessionId: payload.sessionId,
                    event: payload.event,
                    data: baseData,
                })) {
                    await yieldSlot(() => (0, promises_1.setTimeout)(delay * 2 ** (attempt - 2), undefined, { signal: backoffSignal }));
                    attempt--;
                    continue;
                }
                if (changed === 'lost')
                    throw await this.lostCopyFailure(current, payload, attempt, replayData);
                if (changed && changed !== 'unread') {
                    const rebuilt = await this.preflight.preflightDelivery(current, payload.deliveryId, payload.idempotencyKey, {
                        sessionId: payload.sessionId,
                        event: payload.event,
                        baseData: changed,
                    });
                    if (rebuilt === 'unrecorded')
                        throw new UnrecordedWebhookFailure('a rebuilt delivery could not be recorded');
                    if (!rebuilt || rebuilt === 'cancelled')
                        return false;
                    ({ finalPayload: payload, body } = rebuilt);
                    baseData = changed;
                    storedHash = undefined;
                    if (replayData)
                        replayData = changed;
                }
            }
            try {
                const row = await this.webhookRepository.findOne({ where: { id: webhook.id } }).catch((error) => {
                    this.logger.warn('Could not re-read the webhook before a delivery attempt; using the row read last', {
                        webhookId: webhook.id,
                        deliveryId: payload.deliveryId,
                        error: error instanceof Error ? error.message : String(error),
                        action: 'webhook_stale_check_failed',
                    });
                    return current;
                });
                if (!(0, deliver_once_1.isDeliverableWebhook)(row, payload.event, payload.sessionId)) {
                    this.logger.warn('Skipping webhook delivery: webhook removed, disabled, unsubscribed or reassigned', {
                        webhookId: webhook.id,
                        event: payload.event,
                        deliveryId: payload.deliveryId,
                        idempotencyKey: payload.idempotencyKey,
                        action: 'webhook_skipped_stale',
                    });
                    this.failingWebhooks.delete(webhook.id);
                    return false;
                }
                current = row;
                const headers = (0, deliver_once_1.buildDeliveryHeaders)(current, payload.event, payload.idempotencyKey, payload.deliveryId, body, attempt - 1);
                if (attempt > 1)
                    backoffSignal.throwIfAborted();
                await (0, deliver_once_1.postWebhookPayload)(current.url, body, headers, this.configService.get('webhook.timeout', 10000));
                this.failingWebhooks.delete(webhook.id);
                try {
                    await this.webhookRepository.update(webhook.id, {
                        lastTriggeredAt: new Date(),
                    });
                }
                catch (bookkeepingError) {
                    this.logger.error(`Webhook delivered to ${webhook.id} but lastTriggeredAt update failed`, bookkeepingError instanceof Error ? bookkeepingError.message : String(bookkeepingError), { webhookId: webhook.id, deliveryId: payload.deliveryId, action: 'webhook_bookkeeping_failed' });
                }
                await (0, record_delivery_failure_1.clearDeliveryFailureRows)(this.failureRepository, this.logger, webhook.id, payload.idempotencyKey);
                this.logger.debug(`Webhook delivered to ${webhook.id}`, {
                    webhookId: webhook.id,
                    deliveryId: payload.deliveryId,
                    action: 'webhook_delivered',
                });
                return true;
            }
            catch (error) {
                if ((0, exports.isAbortedBackoff)(error, backoffSignal))
                    throw error;
                this.markFailingWebhook(webhook.id);
                this.logger.error(`Webhook delivery failed for ${webhook.id}`, String(error), {
                    webhookId: webhook.id,
                    attempt,
                    deliveryId: payload.deliveryId,
                    action: 'webhook_delivery_failed',
                });
                if (attempt < (options.singleAttempt ? 1 : current.retryCount)) {
                    await yieldSlot(() => (0, promises_1.setTimeout)(delay * 2 ** (attempt - 1), undefined, { signal: backoffSignal }));
                    continue;
                }
                if (replayData && baseData) {
                    const changed = await this.messageChange(webhook.id, payload.idempotencyKey, {
                        sessionId: payload.sessionId,
                        event: payload.event,
                        baseData,
                        storedHash,
                    });
                    if (changed === 'lost') {
                        if (this.outbox.unwrittenCopy(webhook.id, payload.idempotencyKey, payload.event) === null) {
                            replayData = undefined;
                        }
                    }
                    else if (changed !== undefined && changed !== 'unread')
                        replayData = changed ?? undefined;
                }
                const recorded = await (0, deliver_once_1.recordTerminalFailure)(this.failureRepository, this.logger, {
                    webhookId: webhook.id,
                    sessionId: payload.sessionId,
                    event: payload.event,
                    url: current.url,
                    idempotencyKey: payload.idempotencyKey,
                    deliveryId: payload.deliveryId,
                    attempts: attempt,
                    error,
                    ...(replayData ? { payload: replayData, payloadRetentionHours: this.payloadRetentionHours() } : {}),
                });
                if (recorded !== false)
                    (0, webhook_delivery_metrics_1.incrementWebhookDeliveryFailures)();
                if (recorded === null)
                    throw new UnrecordedWebhookFailure((0, ssrf_guard_1.redactSsrfError)(error));
                throw error;
            }
        }
    }
    async lostCopyFailure(webhook, payload, attempts, replayData) {
        const error = new Error(webhook_outbox_service_1.LOST_COPY_ERROR);
        const kept = replayData && this.outbox.unwrittenCopy(webhook.id, payload.idempotencyKey, payload.event) !== null;
        const recorded = await (0, deliver_once_1.recordTerminalFailure)(this.failureRepository, this.logger, {
            webhookId: webhook.id,
            sessionId: payload.sessionId,
            event: payload.event,
            url: webhook.url,
            idempotencyKey: payload.idempotencyKey,
            deliveryId: payload.deliveryId,
            attempts,
            error,
            ...(kept ? { payload: replayData, payloadRetentionHours: this.payloadRetentionHours() } : {}),
        });
        if (recorded !== false)
            (0, webhook_delivery_metrics_1.incrementWebhookDeliveryFailures)();
        return recorded === null ? new UnrecordedWebhookFailure(webhook_outbox_service_1.LOST_COPY_ERROR) : error;
    }
    markFailingWebhook(webhookId) {
        this.failingWebhooks.delete(webhookId);
        this.failingWebhooks.add(webhookId);
        while (this.failingWebhooks.size > exports.FAILING_WEBHOOKS_MAX) {
            const oldest = this.failingWebhooks.values().next().value;
            if (oldest === undefined)
                break;
            this.failingWebhooks.delete(oldest);
        }
    }
};
exports.WebhookDeliveryService = WebhookDeliveryService;
exports.WebhookDeliveryService = WebhookDeliveryService = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, typeorm_1.InjectRepository)(webhook_entity_1.Webhook, 'data')),
    __param(1, (0, typeorm_1.InjectRepository)(webhook_delivery_failure_entity_1.WebhookDeliveryFailure, 'data')),
    __param(5, (0, common_1.Optional)()),
    __param(6, (0, common_1.Optional)()),
    __param(6, (0, bullmq_1.InjectQueue)(queue_names_1.QUEUE_NAMES.WEBHOOK)),
    __param(7, (0, common_1.Optional)()),
    __param(8, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [typeorm_2.Repository,
        typeorm_2.Repository,
        config_1.ConfigService,
        hooks_1.HookManager,
        webhook_outbox_service_1.WebhookOutboxService,
        lid_mapping_store_service_1.LidMappingStoreService,
        bullmq_2.Queue,
        recovery_journal_1.RecoveryJournal,
        plugin_loader_service_1.PluginLoaderService])
], WebhookDeliveryService);
//# sourceMappingURL=webhook-delivery.service.js.map