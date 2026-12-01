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
exports.RedriveService = void 0;
const common_1 = require("@nestjs/common");
const typeorm_1 = require("@nestjs/typeorm");
const crypto_1 = require("crypto");
const typeorm_2 = require("typeorm");
const integration_delivery_failure_entity_1 = require("./entities/integration-delivery-failure.entity");
const ingress_event_entity_1 = require("./entities/ingress-event.entity");
const ingress_enqueue_service_1 = require("./ingress-enqueue.service");
const ordering_lock_1 = require("./ordering-lock");
const integration_constants_1 = require("./integration.constants");
const logger_service_1 = require("../../common/services/logger.service");
const date_transformer_1 = require("../../common/transformers/date.transformer");
const database_unavailable_filter_1 = require("../../common/filters/database-unavailable.filter");
const plugin_activation_1 = require("../../core/plugins/plugin-activation");
const REDRIVE_BATCH_SIZE = 100;
const REDRIVE_CLAIM_EXPIRY_MS = 5 * 60_000;
let RedriveService = class RedriveService {
    repo;
    events;
    ingressEnqueue;
    logger = (0, logger_service_1.createLogger)('IntegrationRedrive');
    lock = new ordering_lock_1.KeyedAsyncLock();
    stop = new AbortController();
    inFlight = new Set();
    constructor(repo, events, ingressEnqueue) {
        this.repo = repo;
        this.events = events;
        this.ingressEnqueue = ingressEnqueue;
    }
    async onModuleDestroy() {
        this.stop.abort();
        if (this.inFlight.size === 0)
            return;
        let timer;
        const settled = await Promise.race([
            Promise.allSettled([...this.inFlight]).then(() => true),
            new Promise(resolve => (timer = setTimeout(resolve, integration_constants_1.INGRESS_SHUTDOWN_WAIT_MS, false))),
        ]);
        clearTimeout(timer);
        if (!settled) {
            this.logger.warn('Ingress redrive still running at shutdown; continuing without it', {
                waitMs: integration_constants_1.INGRESS_SHUTDOWN_WAIT_MS,
                action: 'ingress_redrive_shutdown_timeout',
            });
        }
    }
    redriveInstance(pluginId, instanceId, sessionScope, progress = { redriven: 0 }) {
        const run = this.lock.run(`redrive:${pluginId}:${instanceId}`, () => this.redriveBatch(pluginId, instanceId, sessionScope, progress));
        this.inFlight.add(run);
        const forget = () => void this.inFlight.delete(run);
        run.then(forget, forget);
        return run;
    }
    async redriveBatch(pluginId, instanceId, sessionScope, progress) {
        const base = { pluginId, instanceId, direction: 'inbound', redriven: false };
        const where = (0, plugin_activation_1.isAllSessionsScope)(sessionScope)
            ? [
                { ...base, sessionId: (0, typeorm_2.IsNull)() },
                { ...base, sessionId: '*' },
            ]
            : { ...base, sessionId: sessionScope };
        const order = { attempts: 'ASC', createdAt: 'ASC' };
        const free = () => {
            const claimedAt = this.unclaimed();
            return Array.isArray(where) ? where.map(scope => ({ ...scope, claimedAt })) : { ...where, claimedAt };
        };
        const rows = this.stop.signal.aborted
            ? []
            : await this.repo.find({ select: { id: true }, where: free(), order, take: REDRIVE_BATCH_SIZE });
        for (const { id } of rows) {
            if (this.stop.signal.aborted)
                break;
            let row;
            try {
                const scopes = free();
                row = await this.repo.findOneBy(Array.isArray(scopes) ? scopes.map(scope => ({ ...scope, id })) : { ...scopes, id });
            }
            catch (rowError) {
                this.logger.error('A dead letter could not be read and is skipped', rowError instanceof Error ? rowError.message : String(rowError), { id, action: 'ingress_redrive_row_unreadable' });
                await this.repo.increment({ id }, 'attempts', 1).catch(() => undefined);
                continue;
            }
            if (!row)
                continue;
            if (this.stop.signal.aborted)
                break;
            const stored = (row.payload ?? {});
            const { affected } = await this.repo.update({ id: row.id, redriven: false, claimedAt: this.unclaimed() }, { claimedAt: new Date() });
            if (!affected)
                continue;
            const heldEvent = row.deliveryId
                ? await this.holdEvent(pluginId, instanceId, row.deliveryId).catch(async (error) => {
                    await this.putBack(row, false).catch(() => undefined);
                    throw error;
                })
                : false;
            if (row.claimedAt) {
                this.logger.warn('A delivery an earlier redrive took and never settled is taken again; its handler may get it twice', {
                    id: row.id,
                    deliveryId: row.deliveryId,
                    claimedAt: row.claimedAt.toISOString(),
                    action: 'ingress_redrive_claim_expired',
                });
            }
            const jobId = `redrive:${row.id}:${Math.max(0, row.attempts ?? 0)}:${(0, crypto_1.randomUUID)()}`;
            const result = await this.ingressEnqueue
                .enqueue({
                pluginId,
                instanceId,
                route: stored.route ?? '',
                method: stored.method ?? 'POST',
                deliveryId: row.deliveryId ?? row.id,
                sessionId: row.sessionId ?? undefined,
                providerConversationId: stored.providerConversationId,
                payload: stored.ingress,
            }, jobId, this.stop.signal)
                .catch(err => {
                if (this.stop.signal.aborted)
                    return undefined;
                throw err;
            });
            if (!result) {
                await this.putBack(row, heldEvent);
                break;
            }
            const { outcome, error } = result;
            if (outcome !== 'failed') {
                progress.redriven++;
                await this.repo.update({ id: row.id }, { redriven: true, claimedAt: null }).catch((error) => this.logger.warn('A redriven delivery went out but could not be retired; a redrive takes it again later', {
                    id: row.id,
                    deliveryId: row.deliveryId,
                    error: error instanceof Error ? error.message : String(error),
                    action: 'ingress_redrive_retire_failed',
                }));
                if (row.deliveryId) {
                    await this.events
                        .update({ pluginId, instanceId, providerDeliveryId: row.deliveryId, dispatchState: 'dispatched' }, { payload: null })
                        .catch(() => undefined);
                }
            }
            else {
                await this.putBack(row, heldEvent, error ?? 'redrive dispatch failed');
            }
        }
        const remaining = await this.repo.count({ where });
        return { redriven: progress.redriven, remaining, batchSize: REDRIVE_BATCH_SIZE };
    }
    async holdEvent(pluginId, instanceId, providerDeliveryId) {
        const { affected } = await this.events.update({ pluginId, instanceId, providerDeliveryId, dispatchState: 'pending' }, { dispatchState: 'dispatched', lastDispatchAt: new Date() });
        return Boolean(affected);
    }
    unclaimed() {
        const expired = date_transformer_1.DateTransformer.to(new Date(Date.now() - REDRIVE_CLAIM_EXPIRY_MS));
        return (0, typeorm_2.Raw)(column => `(${column} IS NULL OR ${column} <= :claimExpired)`, { claimExpired: expired });
    }
    async putBack(row, heldEvent, failure) {
        try {
            await this.repo.update({ id: row.id }, failure === undefined
                ? { claimedAt: null }
                : { claimedAt: null, attempts: Math.max(0, row.attempts ?? 0) + 1, lastError: failure });
        }
        catch (error) {
            this.logger.error('A redrive that did not go out could not be put back; a redrive takes it again five minutes after it was taken', error instanceof Error ? error.message : String(error), { id: row.id, deliveryId: row.deliveryId, action: 'ingress_redrive_put_back_failed' });
            throw (0, database_unavailable_filter_1.markAfterEffect)(error);
        }
        if (heldEvent)
            await this.restoreEvent(row);
    }
    async restoreEvent(row) {
        await this.events
            .update({
            pluginId: row.pluginId,
            instanceId: row.instanceId,
            providerDeliveryId: row.deliveryId,
            dispatchState: 'dispatched',
        }, { dispatchState: 'pending' })
            .catch((error) => this.logger.warn('A held ingress event could not be handed back to the reconciler; its dead letter redrives it', {
            id: row.id,
            deliveryId: row.deliveryId,
            error: error instanceof Error ? error.message : String(error),
            action: 'ingress_redrive_event_restore_failed',
        }));
    }
};
exports.RedriveService = RedriveService;
exports.RedriveService = RedriveService = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, typeorm_1.InjectRepository)(integration_delivery_failure_entity_1.IntegrationDeliveryFailure, 'data')),
    __param(1, (0, typeorm_1.InjectRepository)(ingress_event_entity_1.IngressEvent, 'data')),
    __metadata("design:paramtypes", [typeorm_2.Repository,
        typeorm_2.Repository,
        ingress_enqueue_service_1.IngressEnqueueService])
], RedriveService);
//# sourceMappingURL=redrive.service.js.map