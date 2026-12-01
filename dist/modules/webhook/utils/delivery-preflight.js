"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DeliveryPreflight = void 0;
const record_delivery_failure_1 = require("./record-delivery-failure");
const inline_media_1 = require("../../../common/utils/inline-media");
const webhook_delivery_metrics_1 = require("../../../common/metrics/webhook-delivery-metrics");
const ssrf_guard_1 = require("../../../common/security/ssrf-guard");
const hook_results_1 = require("../../../core/hooks/hook-results");
const DEFAULT_WEBHOOK_MAX_PAYLOAD_BYTES = 1024 * 1024;
class DeliveryPreflight {
    failureRepository;
    configService;
    hookManager;
    logger;
    constructor(failureRepository, configService, hookManager, logger) {
        this.failureRepository = failureRepository;
        this.configService = configService;
        this.hookManager = hookManager;
        this.logger = logger;
    }
    async recordUndelivered(webhook, deliveryId, idempotencyKey, error, action, ctx) {
        const { sessionId, event } = ctx;
        const lastError = (0, ssrf_guard_1.redactSsrfError)(error, this.logger, 'webhook dispatch');
        const recorded = await (0, record_delivery_failure_1.recordWebhookDeliveryFailure)(this.failureRepository, this.logger, {
            webhookId: webhook.id,
            sessionId,
            event,
            url: webhook.url,
            idempotencyKey,
            deliveryId,
            attempts: 0,
            lastStatusCode: null,
            lastError,
        });
        if (recorded !== false)
            (0, webhook_delivery_metrics_1.incrementWebhookDeliveryFailures)();
        try {
            await this.hookManager.execute('webhook:error', { sessionId, event, webhookId: webhook.id, deliveryId, error: lastError }, { sessionId, source: 'WebhookService' });
        }
        catch (hookError) {
            this.logger.error('webhook:error hook failed while reporting an undelivered webhook', String(hookError), {
                webhookId: webhook.id,
                deliveryId,
                action: 'webhook_error_hook_failed',
            });
        }
        this.logger.error(`Webhook ${webhook.id} was not dispatched`, lastError, {
            webhookId: webhook.id,
            deliveryId,
            action,
        });
        return recorded !== null;
    }
    isPreEgressFailClosed() {
        if (typeof this.hookManager.isPreEgressFailClosed === 'function') {
            return this.hookManager.isPreEgressFailClosed();
        }
        const configured = this.configService.get('hooks.preEgressFailClosed');
        if (typeof configured === 'boolean')
            return configured;
        if (typeof configured === 'string')
            return configured.trim().toLowerCase() === 'true';
        return process.env.HOOK_PRE_EGRESS_FAIL_CLOSED?.trim().toLowerCase() === 'true';
    }
    async preflightDelivery(webhook, deliveryId, idempotencyKey, ctx) {
        const { sessionId, event, baseData } = ctx;
        try {
            const payload = {
                event,
                timestamp: new Date().toISOString(),
                sessionId,
                idempotencyKey,
                deliveryId,
                data: structuredClone(baseData),
            };
            const payloadTimestamp = payload.timestamp;
            const { continue: shouldContinue, data: hookResult } = await this.hookManager.execute('webhook:before', { sessionId, event, payload }, {
                sessionId,
                source: 'WebhookService',
                accept: hook_results_1.isWebhookBeforeResult,
            });
            if (!shouldContinue) {
                this.logger.debug(`Webhook dispatch cancelled by plugin for ${event}`, {
                    webhookId: webhook.id,
                    action: 'webhook_cancelled_by_plugin',
                });
                return 'cancelled';
            }
            let finalPayload;
            if (this.isPreEgressFailClosed()) {
                const hasOwnPayload = (0, hook_results_1.isPlainObject)(hookResult) && Object.prototype.hasOwnProperty.call(hookResult, 'payload');
                const candidatePayload = hasOwnPayload ? hookResult.payload : undefined;
                if (!hasOwnPayload || !(0, hook_results_1.isPlainObject)(candidatePayload)) {
                    const received = !(0, hook_results_1.isPlainObject)(hookResult)
                        ? Array.isArray(hookResult)
                            ? 'array'
                            : hookResult === null
                                ? 'null'
                                : typeof hookResult
                        : !hasOwnPayload
                            ? 'missing payload'
                            : Array.isArray(candidatePayload)
                                ? 'array payload'
                                : candidatePayload === null
                                    ? 'null payload'
                                    : `${typeof candidatePayload} payload`;
                    throw new Error(`A webhook:before hook returned an unusable payload (${received}) while fail-closed mode is enabled`);
                }
                finalPayload = candidatePayload;
            }
            else {
                const hookPayload = hookResult?.payload ?? payload;
                const usable = (0, hook_results_1.isPlainObject)(hookPayload);
                if (!usable) {
                    this.logger.warn('A webhook:before hook returned a payload that is not an object; sending the original', {
                        webhookId: webhook.id,
                        event,
                        received: Array.isArray(hookPayload) ? 'array' : typeof hookPayload,
                        action: 'hook_payload_discarded',
                    });
                }
                finalPayload = usable ? hookPayload : payload;
            }
            finalPayload.event = event;
            finalPayload.sessionId = sessionId;
            finalPayload.timestamp = payloadTimestamp;
            finalPayload.idempotencyKey = idempotencyKey;
            finalPayload.deliveryId = deliveryId;
            const maxPayloadBytes = this.configService.get('webhook.maxPayloadBytes', DEFAULT_WEBHOOK_MAX_PAYLOAD_BYTES);
            let body = JSON.stringify(finalPayload);
            let payloadBytes = Buffer.byteLength(body, 'utf8');
            if (payloadBytes > maxPayloadBytes) {
                const shedData = (0, inline_media_1.shedInlineMedia)(finalPayload.data, 0);
                if (shedData !== finalPayload.data) {
                    finalPayload.data = shedData;
                    body = JSON.stringify(finalPayload);
                    payloadBytes = Buffer.byteLength(body, 'utf8');
                }
            }
            if (payloadBytes > maxPayloadBytes) {
                const recorded = await this.recordUndelivered(webhook, deliveryId, idempotencyKey, new Error(`Webhook payload is ${payloadBytes} bytes after webhook:before hooks, exceeding the ${maxPayloadBytes}-byte cap`), 'webhook_payload_oversize', ctx);
                return recorded ? null : 'unrecorded';
            }
            return { finalPayload, body };
        }
        catch (error) {
            const recorded = await this.recordUndelivered(webhook, deliveryId, idempotencyKey, error, 'webhook_dispatch_preflight_failed', ctx);
            return recorded ? null : 'unrecorded';
        }
    }
}
exports.DeliveryPreflight = DeliveryPreflight;
//# sourceMappingURL=delivery-preflight.js.map