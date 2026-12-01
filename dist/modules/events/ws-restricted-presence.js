"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.WsRestrictedPresenceTracker = exports.WS_RESTRICTED_PRESENCE_TRACKER = exports.PRUNE_STALE_MEMBERS_LUA = exports.WS_RESTRICTED_CACHE_TTL_MS = exports.WS_RESTRICTED_HEARTBEAT_MS = exports.WS_RESTRICTED_TTL_MS = exports.WS_RESTRICTED_PROBE_KEY = exports.WS_RESTRICTED_NODE_KEY_PREFIX = exports.WS_RESTRICTED_NODES_KEY = void 0;
const ioredis_1 = __importDefault(require("ioredis"));
const crypto_1 = require("crypto");
const logger_service_1 = require("../../common/services/logger.service");
const redis_io_adapter_1 = require("./redis-io.adapter");
exports.WS_RESTRICTED_NODES_KEY = 'openwa:ws:restricted-nodes';
exports.WS_RESTRICTED_NODE_KEY_PREFIX = 'openwa:ws:restricted-node:';
exports.WS_RESTRICTED_PROBE_KEY = 'openwa:ws:restricted-probe';
exports.WS_RESTRICTED_TTL_MS = 30_000;
exports.WS_RESTRICTED_HEARTBEAT_MS = 10_000;
exports.WS_RESTRICTED_CACHE_TTL_MS = 2_000;
const PRUNE_CHUNK_SIZE = 500;
exports.PRUNE_STALE_MEMBERS_LUA = [
    'local setKey = KEYS[1]',
    'local alive = 0',
    'for i = 1, #ARGV do',
    "  if redis.call('EXISTS', KEYS[i + 1]) == 1 then",
    '    alive = alive + 1',
    '  else',
    "    redis.call('SREM', setKey, ARGV[i])",
    '  end',
    'end',
    'return alive',
].join('\n');
exports.WS_RESTRICTED_PRESENCE_TRACKER = Symbol('WS_RESTRICTED_PRESENCE_TRACKER');
function parsePruneAliveCount(reply) {
    if (typeof reply === 'number') {
        return Number.isInteger(reply) && reply >= 0 ? reply : null;
    }
    if (typeof reply === 'string' && /^\d+$/.test(reply)) {
        const parsed = Number(reply);
        return Number.isSafeInteger(parsed) ? parsed : null;
    }
    return null;
}
class WsRestrictedPresenceTracker {
    client;
    logger = (0, logger_service_1.createLogger)('WsRestrictedPresence');
    nodeKey;
    ttlMs;
    heartbeatMs;
    cacheTtlMs;
    ownsClient;
    localCheck;
    desiredLocal = false;
    destroyed = false;
    registered = false;
    dirty = false;
    renewRequested = false;
    syncGeneration = 0;
    syncing = false;
    syncLoop = null;
    heartbeatTimer;
    pendingCheck = null;
    distrustUntil = 0;
    cachedCheck = null;
    checkEpoch = 0;
    constructor(client, options = {}) {
        this.client = client;
        this.nodeKey = `${options.nodeId || 'node'}:${(0, crypto_1.randomUUID)().slice(0, 8)}`;
        this.ttlMs = options.ttlMs ?? exports.WS_RESTRICTED_TTL_MS;
        this.heartbeatMs = options.heartbeatMs ?? exports.WS_RESTRICTED_HEARTBEAT_MS;
        this.cacheTtlMs = options.cacheTtlMs ?? exports.WS_RESTRICTED_CACHE_TTL_MS;
        this.ownsClient = options.ownsClient ?? false;
        this.localCheck = options.hasLocalRestricted;
    }
    static createDefault(nodeId, hasLocalRestricted) {
        const logger = (0, logger_service_1.createLogger)('WsRestrictedPresence');
        const redis = new ioredis_1.default({
            ...(0, redis_io_adapter_1.wsRedisOptions)(),
            commandTimeout: redis_io_adapter_1.WS_REDIS_COMMAND_TIMEOUT_MS,
            socketTimeout: redis_io_adapter_1.WS_REDIS_SOCKET_TIMEOUT_MS,
            enableOfflineQueue: false,
            autoResendUnfulfilledCommands: false,
            lazyConnect: true,
        });
        redis.on('error', err => logger.warn(`WebSocket restricted-presence Redis error: ${err.message}`));
        const tracker = new WsRestrictedPresenceTracker(redis, {
            nodeId,
            ownsClient: true,
            hasLocalRestricted,
        });
        redis.on('ready', () => {
            tracker.handleRedisReady();
        });
        redis.connect().catch(() => undefined);
        return tracker;
    }
    bindLocalCheck(hasLocalRestricted) {
        this.localCheck = hasLocalRestricted;
    }
    start() {
        if (this.heartbeatTimer || !this.client || this.destroyed)
            return;
        this.heartbeatTimer = setInterval(() => {
            if (this.destroyed)
                return;
            if (this.localCheck)
                this.desiredLocal = this.localCheck();
            if (this.desiredLocal) {
                void this.scheduleSync(true);
            }
            else if (this.registered || this.dirty) {
                void this.scheduleSync(false);
            }
        }, this.heartbeatMs);
        this.heartbeatTimer.unref?.();
    }
    handleRedisReady() {
        if (this.destroyed)
            return;
        this.invalidateCheckCache();
        if (this.localCheck)
            this.desiredLocal = this.localCheck();
        if (this.desiredLocal) {
            void this.scheduleSync(true);
        }
        else if (this.registered || this.dirty) {
            void this.scheduleSync(false);
        }
    }
    syncLocal(hasLocalRestricted) {
        if (this.destroyed)
            return this.syncLoop ?? Promise.resolve();
        this.invalidateCheckCache();
        this.desiredLocal = hasLocalRestricted;
        return this.scheduleSync(false);
    }
    invalidateCheckCache() {
        this.checkEpoch++;
        this.cachedCheck = null;
    }
    hasRestrictedNodes() {
        if (!this.isReady() || Date.now() < this.distrustUntil)
            return Promise.resolve(true);
        const now = Date.now();
        if (this.cacheTtlMs > 0 && this.cachedCheck && now < this.cachedCheck.expiresAt) {
            return Promise.resolve(this.cachedCheck.value);
        }
        if (this.pendingCheck)
            return this.pendingCheck;
        const epoch = this.checkEpoch;
        const check = this.queryClusterRestrictedNodes(epoch).finally(() => {
            if (this.pendingCheck === check)
                this.pendingCheck = null;
        });
        this.pendingCheck = check;
        return check;
    }
    async destroy() {
        this.destroyed = true;
        this.desiredLocal = false;
        this.renewRequested = false;
        this.invalidateCheckCache();
        if (this.heartbeatTimer) {
            clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = undefined;
        }
        const deadlineAt = Date.now() + redis_io_adapter_1.WS_REDIS_QUIT_TIMEOUT_MS;
        const raceDeadline = async (work) => {
            const remaining = deadlineAt - Date.now();
            if (remaining <= 0)
                return;
            let timer;
            const deadline = new Promise(resolve => {
                timer = setTimeout(resolve, remaining);
                timer.unref?.();
            });
            try {
                await Promise.race([work, deadline]);
            }
            finally {
                if (timer)
                    clearTimeout(timer);
            }
        };
        await raceDeadline(this.scheduleSync(false));
        if (!this.ownsClient || !this.client)
            return;
        try {
            await raceDeadline(this.client.quit?.().catch(() => undefined) ?? Promise.resolve());
        }
        finally {
            this.client.disconnect?.();
        }
    }
    scheduleSync(forceRenew) {
        if (forceRenew && !this.destroyed)
            this.renewRequested = true;
        this.syncGeneration++;
        if (!this.syncing) {
            this.syncing = true;
            const loop = this.runSyncLoop();
            if (this.syncing)
                this.syncLoop = loop;
            return loop;
        }
        return this.syncLoop;
    }
    async runSyncLoop() {
        try {
            while (true) {
                const gen = this.syncGeneration;
                const want = !this.destroyed && this.desiredLocal;
                const renew = this.renewRequested;
                this.renewRequested = false;
                if (want) {
                    if (!this.registered || renew) {
                        await this.registerLocal();
                    }
                }
                else if (this.registered || this.dirty) {
                    await this.unregisterLocal();
                }
                if (this.syncGeneration === gen && !this.renewRequested) {
                    return;
                }
            }
        }
        finally {
            this.syncing = false;
            this.syncLoop = null;
        }
    }
    isReady() {
        if (!this.client)
            return false;
        return this.client.status === undefined || this.client.status === 'ready';
    }
    async assertAcceptsWrites() {
        try {
            await this.client.set(exports.WS_RESTRICTED_PROBE_KEY, '1', 'PX', 1_000);
        }
        catch (err) {
            this.distrustUntil = Date.now() + 2 * this.heartbeatMs;
            throw err;
        }
    }
    leaseKey(member) {
        return `${exports.WS_RESTRICTED_NODE_KEY_PREFIX}${member}`;
    }
    async registerLocal() {
        if (!this.isReady()) {
            this.registered = false;
            return;
        }
        this.dirty = true;
        try {
            await this.client.set(this.leaseKey(this.nodeKey), '1', 'PX', this.ttlMs);
            if (this.destroyed) {
                this.registered = false;
                return;
            }
            await this.client.sadd(exports.WS_RESTRICTED_NODES_KEY, this.nodeKey);
            this.registered = true;
        }
        catch (err) {
            this.registered = false;
            this.logger.debug(`Could not register restricted-socket presence: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    async unregisterLocal() {
        this.registered = false;
        if (!this.isReady())
            return;
        try {
            await this.client.srem(exports.WS_RESTRICTED_NODES_KEY, this.nodeKey);
            await this.client.del(this.leaseKey(this.nodeKey));
            this.dirty = false;
        }
        catch (err) {
            this.logger.debug(`Could not clear restricted-socket presence: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    async queryClusterRestrictedNodes(epoch) {
        try {
            const members = await this.client.smembers(exports.WS_RESTRICTED_NODES_KEY);
            if (!Array.isArray(members) || members.length === 0) {
                await this.assertAcceptsWrites();
                if (this.cacheTtlMs > 0 && epoch === this.checkEpoch && !this.destroyed) {
                    this.cachedCheck = { value: false, expiresAt: Date.now() + this.cacheTtlMs };
                }
                return false;
            }
            const leases = await this.client.mget(...members.map(member => this.leaseKey(member)));
            const dead = [];
            let alive = false;
            for (let i = 0; i < members.length; i++) {
                if (leases[i] !== null && leases[i] !== undefined) {
                    alive = true;
                }
                else {
                    dead.push(members[i]);
                }
            }
            if (dead.length > 0) {
                await this.assertAcceptsWrites();
                let pruned = false;
                for (let offset = 0; offset < dead.length; offset += PRUNE_CHUNK_SIZE) {
                    const batch = dead.slice(offset, offset + PRUNE_CHUNK_SIZE);
                    const leaseKeys = batch.map(member => this.leaseKey(member));
                    const stillAlive = parsePruneAliveCount(await this.client.eval(exports.PRUNE_STALE_MEMBERS_LUA, 1 + leaseKeys.length, exports.WS_RESTRICTED_NODES_KEY, ...leaseKeys, ...batch));
                    if (stillAlive === null || stillAlive > 0)
                        alive = true;
                    if (stillAlive === null || stillAlive < batch.length)
                        pruned = true;
                }
                if (pruned) {
                    this.distrustUntil = Date.now() + this.heartbeatMs;
                    alive = true;
                }
            }
            if (this.cacheTtlMs > 0 && epoch === this.checkEpoch && !this.destroyed) {
                this.cachedCheck = { value: alive, expiresAt: Date.now() + this.cacheTtlMs };
            }
            return alive;
        }
        catch (err) {
            this.logger.debug(`Could not query restricted-socket presence; failing open to chat-room fan-out: ${err instanceof Error ? err.message : String(err)}`);
            return true;
        }
    }
}
exports.WsRestrictedPresenceTracker = WsRestrictedPresenceTracker;
//# sourceMappingURL=ws-restricted-presence.js.map