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
exports.WebhookReconcilerService = void 0;
exports.resolveWebhookReconcilerOptions = resolveWebhookReconcilerOptions;
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const typeorm_1 = require("@nestjs/typeorm");
const typeorm_2 = require("typeorm");
const webhook_entity_1 = require("./entities/webhook.entity");
const webhook_delivery_failure_entity_1 = require("./entities/webhook-delivery-failure.entity");
const webhook_outbox_service_1 = require("./webhook-outbox.service");
const webhook_delivery_service_1 = require("./webhook-delivery.service");
const deliver_once_1 = require("./utils/deliver-once");
const logger_service_1 = require("../../common/services/logger.service");
const configuration_1 = require("../../config/configuration");
function resolveWebhookReconcilerOptions(env = process.env) {
    const batch = Number(env.WEBHOOK_RECONCILE_BATCH_SIZE);
    const maxAttempts = Number(env.WEBHOOK_RECONCILE_MAX_ATTEMPTS);
    return {
        intervalMs: (0, configuration_1.resolveNonNegativeIntEnv)(env.WEBHOOK_RECONCILE_INTERVAL_MS, 60_000),
        graceMs: (0, configuration_1.resolveNonNegativeIntEnv)(env.WEBHOOK_RECONCILE_GRACE_MS, 60_000),
        batchSize: Number.isInteger(batch) && batch >= 1 ? batch : 50,
        maxAttempts: Number.isInteger(maxAttempts) && maxAttempts >= 1 ? maxAttempts : 5,
    };
}
let WebhookReconcilerService = class WebhookReconcilerService {
    webhooks;
    outbox;
    delivery;
    configService;
    deliveryFailures;
    logger = (0, logger_service_1.createLogger)('WebhookReconcilerService');
    timer;
    inFlight;
    stop = new AbortController();
    cursor;
    failedPass = false;
    holdUntil = 0;
    constructor(webhooks, outbox, delivery, configService, deliveryFailures) {
        this.webhooks = webhooks;
        this.outbox = outbox;
        this.delivery = delivery;
        this.configService = configService;
        this.deliveryFailures = deliveryFailures;
    }
    onModuleInit() {
        const opts = resolveWebhookReconcilerOptions();
        if (opts.intervalMs <= 0) {
            this.logger.log('Webhook delivery reconciler disabled (WEBHOOK_RECONCILE_INTERVAL_MS=0)');
            return;
        }
        this.timer = setInterval(() => {
            this.sweep(opts).catch(err => this.logger.error('Webhook reconcile sweep failed', err instanceof Error ? err.stack : String(err)));
        }, opts.intervalMs);
        this.timer.unref?.();
    }
    async onModuleDestroy() {
        this.stop.abort();
        if (this.timer)
            clearInterval(this.timer);
        if (!this.inFlight)
            return;
        const waitMs = Math.min(this.configService.get('webhook.shutdownDrainMs', webhook_delivery_service_1.DEFAULT_WEBHOOK_SHUTDOWN_DRAIN_MS), configuration_1.MAX_TIMER_MS);
        let timer;
        const settled = await Promise.race([
            this.inFlight.then(() => true),
            new Promise(resolve => (timer = setTimeout(resolve, waitMs, false))),
        ]);
        clearTimeout(timer);
        if (!settled) {
            this.logger.warn('Webhook reconcile pass still running at shutdown; continuing without it', {
                waitMs,
                action: 'webhook_reconcile_shutdown_timeout',
            });
        }
    }
    async sweep(opts, now = new Date()) {
        const stats = { scanned: 0, replayed: 0, failed: 0, skipped: 0 };
        if (this.inFlight || this.stop.signal.aborted || now.getTime() < this.holdUntil)
            return stats;
        let settle;
        this.inFlight = new Promise(resolve => (settle = resolve));
        try {
            const cutoff = new Date(now.getTime() - opts.graceMs);
            let scannedThrough;
            let covered = 0;
            const onScanned = (id, count) => {
                scannedThrough = id;
                covered = count;
            };
            let rows = await this.outbox.findStale(cutoff, opts.batchSize, this.cursor, onScanned);
            if (this.failedPass) {
                this.failedPass = false;
                if (opts.graceMs > 0) {
                    this.holdUntil = now.getTime() + opts.graceMs;
                    this.logger.warn('Webhook replays held for one grace period: the database answers again', {
                        graceMs: opts.graceMs,
                        action: 'webhook_reconcile_recovery_hold',
                    });
                    return stats;
                }
            }
            if (rows.length === 0 && !scannedThrough && this.cursor) {
                this.cursor = undefined;
                rows = await this.outbox.findStale(cutoff, opts.batchSize, undefined, onScanned);
            }
            const pageFull = Math.max(covered, rows.length) >= opts.batchSize;
            this.cursor = pageFull ? (scannedThrough ?? rows.at(-1)?.id) : undefined;
            stats.scanned = rows.length;
            const failedWebhooks = new Set();
            for (const row of rows) {
                if (this.stop.signal.aborted)
                    break;
                if (this.delivery.isLocallyPending(row.idempotencyKey)) {
                    stats.skipped++;
                    continue;
                }
                if (this.delivery.isMessageHeld(row.idempotencyKey, row.webhookId, {
                    sessionId: row.sessionId,
                    event: row.event,
                    data: row.payload,
                })) {
                    stats.skipped++;
                    continue;
                }
                const webhook = await this.webhooks.findOne({ where: { id: row.webhookId } });
                if (!(0, deliver_once_1.isDeliverableWebhook)(webhook, row.event, row.sessionId)) {
                    await this.outbox.close(row.webhookId, row.idempotencyKey, 'failed', row.event);
                    stats.skipped++;
                    continue;
                }
                if (row.deliveryId && (await this.delivery.isQueueJobPending(row.deliveryId))) {
                    stats.skipped++;
                    continue;
                }
                if (row.deliveryId && (await this.delivery.hasQueueJobCompleted(row.deliveryId))) {
                    await this.outbox.close(row.webhookId, row.idempotencyKey, 'dispatched', row.event);
                    stats.skipped++;
                    continue;
                }
                if (row.state === 'queued' && this.deliveryFailures) {
                    const terminalFailure = await this.deliveryFailures.findOne({
                        select: { id: true },
                        where: { webhookId: row.webhookId, idempotencyKey: row.idempotencyKey, attempts: (0, typeorm_2.MoreThan)(0) },
                    });
                    if (terminalFailure) {
                        await this.outbox.close(row.webhookId, row.idempotencyKey, 'failed', row.event);
                        stats.skipped++;
                        continue;
                    }
                }
                if (row.attempts >= opts.maxAttempts) {
                    if (await this.delivery.recordReplayExhaustion(row, webhook.url)) {
                        await this.outbox.close(row.webhookId, row.idempotencyKey, 'failed', row.event);
                    }
                    stats.failed++;
                    continue;
                }
                if (this.stop.signal.aborted)
                    break;
                if (!(await this.outbox.countAttempt(row.id, row.attempts))) {
                    stats.skipped++;
                    continue;
                }
                try {
                    const outcome = await this.delivery.redeliver(webhook, row.sessionId, row.event, row.idempotencyKey, row.payload, { signal: this.stop.signal, oneDirectAttempt: failedWebhooks.has(row.webhookId) });
                    if (outcome === 'failed' || outcome === 'unrecorded') {
                        this.logger.warn(`Replay of ${row.event} to webhook ${row.webhookId} did not deliver`);
                        failedWebhooks.add(row.webhookId);
                        stats.failed++;
                        continue;
                    }
                    if (outcome === 'cancelled')
                        await this.outbox.close(row.webhookId, row.idempotencyKey, 'dispatched', row.event);
                    stats.replayed++;
                }
                catch (error) {
                    if ((0, webhook_delivery_service_1.isAbortedBackoff)(error, this.stop.signal)) {
                        this.logger.log(`Replay of ${row.event} to webhook ${row.webhookId} interrupted by shutdown`);
                        stats.skipped++;
                        continue;
                    }
                    this.logger.warn(`Replay of ${row.event} to webhook ${row.webhookId} failed: ${String(error)}`);
                    stats.failed++;
                }
            }
        }
        catch (error) {
            this.failedPass = true;
            throw error;
        }
        finally {
            this.inFlight = undefined;
            settle();
        }
        return stats;
    }
};
exports.WebhookReconcilerService = WebhookReconcilerService;
exports.WebhookReconcilerService = WebhookReconcilerService = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, typeorm_1.InjectRepository)(webhook_entity_1.Webhook, 'data')),
    __param(4, (0, common_1.Optional)()),
    __param(4, (0, typeorm_1.InjectRepository)(webhook_delivery_failure_entity_1.WebhookDeliveryFailure, 'data')),
    __metadata("design:paramtypes", [typeorm_2.Repository,
        webhook_outbox_service_1.WebhookOutboxService,
        webhook_delivery_service_1.WebhookDeliveryService,
        config_1.ConfigService,
        typeorm_2.Repository])
], WebhookReconcilerService);
//# sourceMappingURL=webhook-reconciler.service.js.map