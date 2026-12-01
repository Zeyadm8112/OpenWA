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
exports.WebhookProcessor = exports.FAILING_WEBHOOKS_MAX = void 0;
const bullmq_1 = require("@nestjs/bullmq");
const bullmq_2 = require("bullmq");
const typeorm_1 = require("@nestjs/typeorm");
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const typeorm_2 = require("typeorm");
const logger_service_1 = require("../../../common/services/logger.service");
const queue_names_1 = require("../queue-names");
const redis_connection_1 = require("../redis-connection");
const close_worker_1 = require("./close-worker");
const webhook_entity_1 = require("../../webhook/entities/webhook.entity");
const webhook_outbox_service_1 = require("../../webhook/webhook-outbox.service");
const message_entity_1 = require("../../message/entities/message.entity");
const lid_mapping_store_service_1 = require("../../../engine/identity/lid-mapping-store.service");
const message_row_judgement_1 = require("../../session/message-row-judgement");
const job_hold_1 = require("../../webhook/utils/job-hold");
const webhook_delivery_failure_entity_1 = require("../../webhook/entities/webhook-delivery-failure.entity");
const record_delivery_failure_1 = require("../../webhook/utils/record-delivery-failure");
const deliver_once_1 = require("../../webhook/utils/deliver-once");
const delivery_preflight_1 = require("../../webhook/utils/delivery-preflight");
const hooks_1 = require("../../../core/hooks");
const ssrf_guard_1 = require("../../../common/security/ssrf-guard");
const webhook_delivery_metrics_1 = require("../../../common/metrics/webhook-delivery-metrics");
const STALL_EXHAUSTION_MESSAGE = 'job stalled more than allowable limit';
exports.FAILING_WEBHOOKS_MAX = 10_000;
let WebhookProcessor = class WebhookProcessor extends bullmq_1.WorkerHost {
    webhookRepository;
    failureRepository;
    hookManager;
    configService;
    outbox;
    messages;
    lidMappingStore;
    webhookQueue;
    logger = (0, logger_service_1.createLogger)('WebhookProcessor');
    failingWebhooks = new Set();
    degradedInFlight = new Map();
    degradedSessionConcurrency;
    preflight;
    constructor(webhookRepository, failureRepository, hookManager, configService, outbox, messages, lidMappingStore, webhookQueue) {
        super();
        this.webhookRepository = webhookRepository;
        this.failureRepository = failureRepository;
        this.hookManager = hookManager;
        this.configService = configService;
        this.outbox = outbox;
        this.messages = messages;
        this.lidMappingStore = lidMappingStore;
        this.webhookQueue = webhookQueue;
        this.degradedSessionConcurrency =
            this.configService.get('webhook.degradedSessionConcurrency') ??
                Math.max(1, Math.floor((0, redis_connection_1.webhookWorkerConcurrency)() / 4));
        this.preflight = new delivery_preflight_1.DeliveryPreflight(failureRepository, configService, hookManager, this.logger);
    }
    async onModuleDestroy() {
        await (0, close_worker_1.closeWorkerIfStarted)(this, this.configService.get('webhook.timeout', 10000) + 5000);
    }
    async process(job, token) {
        const { webhookId, payload } = job.data;
        const sessionId = payload.sessionId;
        const gated = this.failingWebhooks.has(webhookId);
        if (gated) {
            const inFlight = this.degradedInFlight.get(sessionId) ?? 0;
            if (inFlight >= this.degradedSessionConcurrency) {
                return this.delayWithoutAttempt(job, token);
            }
            this.degradedInFlight.set(sessionId, inFlight + 1);
        }
        try {
            return await this.deliver(job, token);
        }
        finally {
            if (gated) {
                const left = (this.degradedInFlight.get(sessionId) ?? 1) - 1;
                if (left > 0)
                    this.degradedInFlight.set(sessionId, left);
                else
                    this.degradedInFlight.delete(sessionId);
            }
        }
    }
    async delayWithoutAttempt(job, token) {
        const base = Math.max(1000, this.configService.get('webhook.retryDelay', 5000));
        const bounces = Math.max(0, job.attemptsStarted - job.attemptsMade - 1);
        const delay = base * 2 ** Math.min(bounces, 6);
        await job.moveToDelayed(Date.now() + delay + Math.floor(Math.random() * delay), token);
        throw new bullmq_2.DelayedError();
    }
    async deliver(job, token) {
        const { webhookId, event, payload, maxRetries } = job.data;
        const startTime = Date.now();
        const sessionId = payload.sessionId;
        this.logger.log(`Processing webhook job ${job.id}`, {
            webhookId,
            event,
            deliveryId: payload.deliveryId,
            idempotencyKey: payload.idempotencyKey,
            attempt: job.attemptsMade + 1,
            action: 'webhook_process_start',
        });
        const ctx = {
            job,
            webhookId,
            url: job.data.url,
            event,
            payload,
            maxRetries,
            sessionId,
            startTime,
        };
        try {
            let current;
            let held;
            let heldElsewhere = false;
            try {
                current = await this.loadDeliverableWebhook(webhookId, event, sessionId);
                held = current ? await this.outbox.currentMessagePayload(webhookId, payload.idempotencyKey, event) : undefined;
                if (current && held === undefined && job.data.unwritten) {
                    if (job.data.unwrittenChange === null)
                        held = null;
                    else if (await this.heldByQueuingNode(payload.deliveryId))
                        heldElsewhere = true;
                    else if (job.data.unwrittenLost)
                        held = 'lost';
                    else if (job.data.unwrittenChange !== undefined)
                        held = job.data.unwrittenChange;
                    else
                        held = await this.storedChange(sessionId, event, job.data.unwritten);
                }
            }
            catch (readError) {
                if (readError instanceof Error && readError.name === 'SyntaxError')
                    throw readError;
                return await this.delayWithoutAttempt(job, token);
            }
            if (!current) {
                this.logger.warn('Skipping queued webhook delivery: webhook removed, disabled or unsubscribed', {
                    webhookId,
                    event,
                    deliveryId: payload.deliveryId,
                    idempotencyKey: payload.idempotencyKey,
                    action: 'webhook_skipped_stale',
                });
                this.failingWebhooks.delete(webhookId);
                await this.outbox.close(webhookId, payload.idempotencyKey, 'dispatched', payload.event);
                return { statusCode: 0, success: false, error: 'webhook removed, disabled or unsubscribed', responseTime: 0 };
            }
            if (heldElsewhere)
                return await this.delayWithoutAttempt(job, token);
            if (held === null) {
                this.logger.warn('Skipping queued webhook delivery: its outbox row was closed (message taken back or delivered)', {
                    webhookId,
                    event,
                    deliveryId: payload.deliveryId,
                    idempotencyKey: payload.idempotencyKey,
                    action: 'webhook_skipped_retracted',
                });
                this.outbox.forgetUnwritten(webhookId, payload.idempotencyKey, payload.event);
                return { statusCode: 0, success: false, error: 'outbox row closed', responseTime: 0 };
            }
            const lost = held === 'lost';
            const copy = held === 'lost' ? job.data.unwritten : held;
            const named = job.data.messageId !== undefined ? { messageId: job.data.messageId } : (copy ?? job.data.replayData);
            if (this.outbox.isMessageHeld(payload.idempotencyKey, webhookId, { sessionId, event, data: named }))
                return await this.delayWithoutAttempt(job, token);
            if (lost)
                return await this.stopLostCopy(ctx, current, token);
            ctx.url = current.url;
            let body = JSON.stringify(payload);
            const changed = (0, deliver_once_1.changedData)(copy, job.data.baseHash);
            if (changed) {
                const rebuilt = await this.preflight.preflightDelivery(current, payload.deliveryId, payload.idempotencyKey, {
                    sessionId,
                    event,
                    baseData: changed,
                });
                if (rebuilt === 'unrecorded')
                    return await this.delayWithoutAttempt(job, token);
                if (!rebuilt || rebuilt === 'cancelled') {
                    await this.outbox.close(webhookId, payload.idempotencyKey, 'dispatched', payload.event);
                    return { statusCode: 0, success: false, error: 'not dispatched', responseTime: 0 };
                }
                ctx.payload = rebuilt.finalPayload;
                body = rebuilt.body;
            }
            const requestHeaders = (0, deliver_once_1.buildDeliveryHeaders)(current, event, payload.idempotencyKey, payload.deliveryId, body, job.attemptsMade);
            const { status, responseTime } = await this.postToReceiver(ctx, body, requestHeaders);
            this.failingWebhooks.delete(webhookId);
            await this.outbox.close(webhookId, payload.idempotencyKey, 'dispatched', payload.event);
            await this.recordSuccessfulDelivery(ctx, status, responseTime);
            return {
                statusCode: status,
                success: true,
                responseTime,
            };
        }
        catch (error) {
            if (error instanceof bullmq_2.DelayedError)
                throw error;
            this.markFailingWebhook(webhookId);
            await this.recordDeliveryFailure(ctx, error);
            throw error;
        }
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
    async loadDeliverableWebhook(webhookId, event, sessionId) {
        const row = await this.webhookRepository.findOne({ where: { id: webhookId } });
        return (0, deliver_once_1.isDeliverableWebhook)(row, event, sessionId) ? row : null;
    }
    async postToReceiver(ctx, body, requestHeaders) {
        const { url, startTime } = ctx;
        const { status } = await (0, deliver_once_1.postWebhookPayload)(url, body, requestHeaders, this.configService.get('webhook.timeout', 10000));
        const responseTime = Date.now() - startTime;
        return { status, responseTime };
    }
    async recordSuccessfulDelivery(ctx, status, responseTime) {
        const { job, webhookId, event, payload, sessionId } = ctx;
        try {
            await this.webhookRepository.update(webhookId, {
                lastTriggeredAt: new Date(),
            });
        }
        catch (bookkeepingError) {
            this.logger.error('Webhook delivered but lastTriggeredAt update failed', bookkeepingError instanceof Error ? bookkeepingError.message : String(bookkeepingError), { webhookId, deliveryId: payload.deliveryId, action: 'webhook_bookkeeping_failed' });
        }
        await (0, record_delivery_failure_1.clearDeliveryFailureRows)(this.failureRepository, this.logger, webhookId, payload.idempotencyKey);
        await this.hookManager.execute('webhook:delivered', {
            sessionId,
            event,
            webhookId,
            deliveryId: payload.deliveryId,
            statusCode: status,
            responseTime,
            attempt: job.attemptsMade + 1,
        }, { sessionId, source: 'WebhookProcessor' });
        this.logger.log(`Webhook delivered successfully`, {
            webhookId,
            event,
            deliveryId: payload.deliveryId,
            idempotencyKey: payload.idempotencyKey,
            statusCode: status,
            responseTime,
            attempt: job.attemptsMade + 1,
            action: 'webhook_delivered',
        });
    }
    async recordDeliveryFailure(ctx, error) {
        const { job, webhookId, url, event, payload, maxRetries, sessionId, startTime } = ctx;
        const responseTime = Date.now() - startTime;
        const errorMessage = error instanceof Error ? error.message : String(error);
        const isFinalAttempt = job.attemptsMade + 1 >= maxRetries;
        this.logger.error(`Webhook delivery failed`, errorMessage, {
            webhookId,
            event,
            deliveryId: payload.deliveryId,
            idempotencyKey: payload.idempotencyKey,
            responseTime,
            attempt: job.attemptsMade + 1,
            maxRetries,
            isFinalAttempt,
            action: 'webhook_failed',
        });
        if (isFinalAttempt) {
            const clientError = (0, ssrf_guard_1.redactSsrfError)(error);
            await this.hookManager.execute('webhook:error', {
                sessionId,
                event,
                webhookId,
                deliveryId: payload.deliveryId,
                error: clientError,
                attempt: job.attemptsMade + 1,
            }, { sessionId, source: 'WebhookProcessor' });
            const recorded = await (0, record_delivery_failure_1.recordWebhookDeliveryFailure)(this.failureRepository, this.logger, {
                webhookId,
                sessionId,
                event,
                url,
                idempotencyKey: payload.idempotencyKey,
                deliveryId: payload.deliveryId,
                attempts: job.attemptsMade + 1,
                lastStatusCode: (0, record_delivery_failure_1.statusCodeFromError)(errorMessage),
                lastError: clientError,
                ...this.failurePayload(await this.replayCopy(job)),
            });
            if (recorded !== false)
                (0, webhook_delivery_metrics_1.incrementWebhookDeliveryFailures)();
            if (recorded !== null)
                await this.outbox.close(webhookId, payload.idempotencyKey, 'dispatched', payload.event);
        }
    }
    async stopLostCopy(ctx, current, token) {
        const { job, webhookId, event, payload, sessionId } = ctx;
        const recorded = await (0, record_delivery_failure_1.recordWebhookDeliveryFailure)(this.failureRepository, this.logger, {
            webhookId,
            sessionId,
            event,
            url: current.url,
            idempotencyKey: payload.idempotencyKey,
            deliveryId: payload.deliveryId,
            attempts: job.attemptsMade + 1,
            lastStatusCode: null,
            lastError: webhook_outbox_service_1.LOST_COPY_ERROR,
            ...(this.lostCopyTaken(job) ? {} : this.failurePayload(job.data.replayData)),
        });
        if (recorded === null)
            return await this.delayWithoutAttempt(job, token);
        if (recorded)
            (0, webhook_delivery_metrics_1.incrementWebhookDeliveryFailures)();
        this.logger.error('Webhook delivery stopped', webhook_outbox_service_1.LOST_COPY_ERROR, {
            webhookId,
            event,
            deliveryId: payload.deliveryId,
            idempotencyKey: payload.idempotencyKey,
            action: 'webhook_failed',
        });
        await this.hookManager.execute('webhook:error', {
            sessionId,
            event,
            webhookId,
            deliveryId: payload.deliveryId,
            error: webhook_outbox_service_1.LOST_COPY_ERROR,
            attempt: job.attemptsMade + 1,
        }, { sessionId, source: 'WebhookProcessor' });
        await this.outbox.close(webhookId, payload.idempotencyKey, 'dispatched', payload.event);
        return { statusCode: 0, success: false, error: webhook_outbox_service_1.LOST_COPY_ERROR, responseTime: 0 };
    }
    lostCopyTaken(job) {
        const { webhookId, payload, unwrittenLost } = job.data;
        return (unwrittenLost === 'taken' || this.outbox.unwrittenCopy(webhookId, payload.idempotencyKey, payload.event) === null);
    }
    async heldByQueuingNode(deliveryId) {
        if (!this.webhookQueue)
            return false;
        const redis = await this.webhookQueue.getBackend().client;
        return (await redis.get((0, job_hold_1.jobHoldKey)(this.webhookQueue, deliveryId))) !== null;
    }
    async storedChange(sessionId, event, data) {
        const edit = webhook_outbox_service_1.MESSAGE_CHANGE_EVENTS.includes(event);
        const waMessageId = edit ? data.messageId : data.id;
        if (!this.messages || typeof waMessageId !== 'string' || !waMessageId)
            return undefined;
        const rows = await this.messages.find({
            where: { sessionId, waMessageId },
            select: {
                id: true,
                chatId: true,
                from: true,
                to: true,
                direction: true,
                author: true,
                type: true,
                body: true,
                metadata: true,
                engineRef: true,
            },
        });
        if (rows.some(row => row.type === 'revoked'))
            return null;
        if (edit || typeof data.chatId !== 'string' || typeof data.fromMe !== 'boolean')
            return undefined;
        const author = typeof data.author === 'string' ? data.author : typeof data.sender === 'string' ? data.sender : undefined;
        const source = { kind: 'edit', chatId: data.chatId, fromMe: data.fromMe, author };
        const resolveLid = this.lidMappingStore ? (jid) => this.lidMappingStore.findPhoneForLid(jid) : undefined;
        for (const row of rows) {
            if (row.metadata?.edited !== true || typeof row.body !== 'string' || row.body === data.body)
                continue;
            if ((await (0, message_row_judgement_1.judgeStoredRow)(row, waMessageId, source, resolveLid)).reason === null) {
                return (0, webhook_outbox_service_1.editedMessagePayload)(data, row.body);
            }
        }
        return undefined;
    }
    async replayCopy(job) {
        const { replayData, webhookId, event, payload, baseHash } = job.data;
        if (!replayData)
            return undefined;
        const held = await this.outbox
            .currentMessagePayload(webhookId, payload.idempotencyKey, event)
            .catch(() => undefined);
        if (held === 'lost')
            return this.lostCopyTaken(job) ? undefined : replayData;
        const changed = (0, deliver_once_1.changedData)(held, baseHash);
        return changed === undefined ? replayData : (changed ?? undefined);
    }
    failurePayload(replayData) {
        const hours = this.configService.get('webhook.failurePayloadRetentionHours', 0);
        return hours > 0 && replayData ? { payload: replayData, payloadRetentionHours: hours } : {};
    }
    async onWorkerFailed(job, error) {
        if (!job || job.deferredFailure !== STALL_EXHAUSTION_MESSAGE || error.message !== STALL_EXHAUSTION_MESSAGE) {
            return;
        }
        const { webhookId, event, payload } = job.data;
        const sessionId = payload.sessionId;
        let url = job.data.url;
        try {
            const current = await this.loadDeliverableWebhook(webhookId, event, sessionId);
            if (!current) {
                this.failingWebhooks.delete(webhookId);
                await this.outbox.close(webhookId, payload.idempotencyKey, 'dispatched', payload.event);
                return;
            }
            url = current.url;
        }
        catch (readError) {
            this.logger.warn('Could not re-read webhook for a stalled job; recording the enqueue-time URL', {
                webhookId,
                error: readError instanceof Error ? readError.message : String(readError),
            });
        }
        this.logger.error('Webhook job failed after stalling beyond the recovery limit', error.message, {
            webhookId,
            event,
            deliveryId: payload.deliveryId,
            idempotencyKey: payload.idempotencyKey,
            attemptsMade: job.attemptsMade,
            action: 'webhook_stall_exhausted',
        });
        await this.hookManager.execute('webhook:error', {
            sessionId,
            event,
            webhookId,
            deliveryId: payload.deliveryId,
            error: error.message,
            attempt: job.attemptsMade,
        }, { sessionId, source: 'WebhookProcessor' });
        const recorded = await (0, record_delivery_failure_1.recordWebhookDeliveryFailure)(this.failureRepository, this.logger, {
            webhookId,
            sessionId,
            event,
            url,
            idempotencyKey: payload.idempotencyKey,
            deliveryId: payload.deliveryId,
            attempts: Math.max(1, job.attemptsMade),
            lastStatusCode: null,
            lastError: error.message,
            ...this.failurePayload(await this.replayCopy(job)),
        });
        if (recorded !== false)
            (0, webhook_delivery_metrics_1.incrementWebhookDeliveryFailures)();
        if (recorded !== null)
            await this.outbox.close(webhookId, payload.idempotencyKey, 'dispatched', payload.event);
    }
};
exports.WebhookProcessor = WebhookProcessor;
__decorate([
    (0, bullmq_1.OnWorkerEvent)('failed'),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Error]),
    __metadata("design:returntype", Promise)
], WebhookProcessor.prototype, "onWorkerFailed", null);
exports.WebhookProcessor = WebhookProcessor = __decorate([
    (0, bullmq_1.Processor)(queue_names_1.QUEUE_NAMES.WEBHOOK, { connection: (0, redis_connection_1.workerConnectionOptions)(), concurrency: (0, redis_connection_1.webhookWorkerConcurrency)() }),
    __param(0, (0, typeorm_1.InjectRepository)(webhook_entity_1.Webhook, 'data')),
    __param(1, (0, typeorm_1.InjectRepository)(webhook_delivery_failure_entity_1.WebhookDeliveryFailure, 'data')),
    __param(5, (0, common_1.Optional)()),
    __param(5, (0, typeorm_1.InjectRepository)(message_entity_1.Message, 'data')),
    __param(6, (0, common_1.Optional)()),
    __param(7, (0, common_1.Optional)()),
    __param(7, (0, bullmq_1.InjectQueue)(queue_names_1.QUEUE_NAMES.WEBHOOK)),
    __metadata("design:paramtypes", [typeorm_2.Repository,
        typeorm_2.Repository,
        hooks_1.HookManager,
        config_1.ConfigService,
        webhook_outbox_service_1.WebhookOutboxService,
        typeorm_2.Repository,
        lid_mapping_store_service_1.LidMappingStoreService,
        bullmq_2.Queue])
], WebhookProcessor);
//# sourceMappingURL=webhook.processor.js.map