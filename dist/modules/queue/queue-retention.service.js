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
exports.QueueRetentionService = exports.QUEUE_RETENTION_BATCH = exports.QUEUE_RETENTION_INTERVAL_MS = void 0;
const common_1 = require("@nestjs/common");
const bullmq_1 = require("@nestjs/bullmq");
const logger_service_1 = require("../../common/services/logger.service");
const guarded_interval_1 = require("../../common/utils/guarded-interval");
const queue_names_1 = require("./queue-names");
const redis_connection_1 = require("./redis-connection");
exports.QUEUE_RETENTION_INTERVAL_MS = 5 * 60_000;
exports.QUEUE_RETENTION_BATCH = 1000;
let QueueRetentionService = class QueueRetentionService {
    logger = (0, logger_service_1.createLogger)('QueueRetention');
    queues;
    failing = new Set();
    stopInterval;
    stopped = false;
    constructor(webhookQueue, ingressQueue) {
        this.queues = [webhookQueue, ingressQueue];
    }
    onModuleInit() {
        this.stopInterval = (0, guarded_interval_1.startGuardedInterval)(() => this.enforce(), exports.QUEUE_RETENTION_INTERVAL_MS, err => this.logger.warn('Queue retention pass failed', { error: String(err), action: 'queue_retention_failed' }));
    }
    onModuleDestroy() {
        this.stopped = true;
        this.stopInterval?.();
    }
    async enforce() {
        for (const queue of this.queues) {
            if (!(await isConnected(queue)))
                continue;
            const { removeOnComplete, removeOnFail } = queue.defaultJobOptions;
            for (const [type, keep] of [
                ['completed', removeOnComplete],
                ['failed', removeOnFail],
            ]) {
                const age = typeof keep === 'object' && 'age' in keep ? keep.age : undefined;
                if (!age)
                    continue;
                const set = `${queue.name} ${type}`;
                try {
                    let removed;
                    do {
                        if (this.stopped)
                            return;
                        removed = (await queue.clean(age * 1000, exports.QUEUE_RETENTION_BATCH, type)).length;
                    } while (removed === exports.QUEUE_RETENTION_BATCH);
                    this.failing.delete(set);
                }
                catch (err) {
                    if (this.stopped || this.failing.has(set))
                        continue;
                    this.failing.add(set);
                    this.logger.warn(`Could not remove ${set} jobs older than ${age} s; retrying every interval`, {
                        error: String(err),
                        action: 'queue_retention_failed',
                    });
                }
            }
        }
    }
};
exports.QueueRetentionService = QueueRetentionService;
exports.QueueRetentionService = QueueRetentionService = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, bullmq_1.InjectQueue)(queue_names_1.QUEUE_NAMES.WEBHOOK)),
    __param(1, (0, bullmq_1.InjectQueue)(queue_names_1.QUEUE_NAMES.INGRESS)),
    __metadata("design:paramtypes", [Function, Function])
], QueueRetentionService);
async function isConnected(queue) {
    try {
        await (0, redis_connection_1.producerReady)(queue);
    }
    catch {
        return false;
    }
    return (await queue.getBackend().client).status === 'ready';
}
//# sourceMappingURL=queue-retention.service.js.map