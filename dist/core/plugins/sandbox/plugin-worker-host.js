"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PluginWorkerHost = exports.SANDBOX_PACED_HOOK_LANES = exports.SANDBOX_MAX_QUEUED_HOOK_BYTES = exports.SANDBOX_MAX_QUEUED_HOOKS = exports.PACED_HOOK_EVENTS = void 0;
exports.pacedHookLane = pacedHookLane;
const crypto_1 = require("crypto");
const v8_1 = require("v8");
const protocol_1 = require("./protocol");
const logger_service_1 = require("../../../common/services/logger.service");
const logger = (0, logger_service_1.createLogger)('PluginWorkerHost');
const SEND_CAP_TIMEOUT_FACTOR = 4;
const MAX_WORKER_ERROR_CHARS = 500;
const MAX_WORKER_TEXT_CHARS = 8192;
const NON_STRING_WORKER_VALUE = '[non-string worker value]';
function workerText(value) {
    if (typeof value !== 'string')
        return NON_STRING_WORKER_VALUE;
    return value.length > MAX_WORKER_TEXT_CHARS ? `${value.slice(0, MAX_WORKER_TEXT_CHARS)}…[truncated]` : value;
}
const MAX_LATE_HOOK_CLAIMS = 32;
exports.PACED_HOOK_EVENTS = new Set(['message:persisted', 'message:deleted']);
exports.SANDBOX_MAX_QUEUED_HOOKS = 10000;
exports.SANDBOX_MAX_QUEUED_HOOK_BYTES = 64 * 1024 * 1024;
exports.SANDBOX_PACED_HOOK_LANES = protocol_1.SANDBOX_MAX_INFLIGHT_CAPS / 2;
function pacedHookLane(sessionId, data) {
    const id = data?.message?.id;
    if (typeof id !== 'string')
        return 0;
    const key = `${sessionId ?? ''}:${id}`;
    let hash = 0x811c9dc5;
    for (let i = 0; i < key.length; i++)
        hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
    return (hash >>> 0) % exports.SANDBOX_PACED_HOOK_LANES;
}
function pacedTally(event, waitForRoom) {
    return waitForRoom ? `${event}, waiting for room` : event;
}
function pacedFull(waiting, bytes) {
    if (waiting.count >= exports.SANDBOX_MAX_QUEUED_HOOKS) {
        return `too many queued notifications (limit ${exports.SANDBOX_MAX_QUEUED_HOOKS})`;
    }
    if (waiting.bytes > 0 && waiting.bytes + bytes > exports.SANDBOX_MAX_QUEUED_HOOK_BYTES) {
        return `queued notifications past ${exports.SANDBOX_MAX_QUEUED_HOOK_BYTES} bytes`;
    }
    return undefined;
}
const WEBHOOK_SEND_DEDUP_MAX = 1024;
const WEBHOOK_SEND_DEDUP_TTL_MS = 15 * 60 * 1000;
const MAX_NET_SCOPE_CACHE = 4096;
const PROGRESS_KINDS = new Set([
    'lifecycle-result',
    'hook-result',
    'webhook-result',
    'health-result',
    'search-result',
]);
class PluginWorkerHost {
    channel;
    capDispatcher;
    onHookSubscribe;
    onWebhookSubscribe;
    onLog;
    runWithHookGuard;
    maxInFlightCaps;
    onSearchProviderRegister;
    onExit;
    capTimeoutMs;
    livenessTimeoutMs;
    onUnresponsive;
    livenessIntervalMs;
    nextId = 1;
    ready = false;
    dead = false;
    readyWaiters = [];
    pending = new Map();
    hookPending = new Map();
    webhookPending = new Map();
    healthPending = new Map();
    searchPending = new Map();
    lateHookClaims = new Map();
    pacedHooks = Array.from({ length: exports.SANDBOX_PACED_HOOK_LANES }, () => Promise.resolve());
    pacedTurns = new Set();
    pacedWaiting = new Map([...exports.PACED_HOOK_EVENTS]
        .flatMap(event => [pacedTally(event), pacedTally(event, true)])
        .map(tally => [tally, { count: 0, bytes: 0, roomWaiters: [] }]));
    pacedResultAt = 0;
    pacedIdleAt = 0;
    pacedClearStarts = new Map();
    inFlightDispatches = new Map();
    webhookSendDedups = new Map();
    activeCaps = new Set();
    sessionToNetScopeId = new Map();
    netScopeIdToSession = new Map();
    inFlightCaps = 0;
    unsettledTimedOutCaps = 0;
    terminated = false;
    lastWorkerError;
    probe;
    unresponsiveReported = false;
    lastWorkerActivityAt = Date.now();
    idleLivenessTimer;
    constructor(channel, capDispatcher, onHookSubscribe, onWebhookSubscribe, onLog, runWithHookGuard, maxInFlightCaps, onSearchProviderRegister, onExit, capTimeoutMs, livenessTimeoutMs, onUnresponsive, livenessIntervalMs = 0) {
        this.channel = channel;
        this.capDispatcher = capDispatcher;
        this.onHookSubscribe = onHookSubscribe;
        this.onWebhookSubscribe = onWebhookSubscribe;
        this.onLog = onLog;
        this.runWithHookGuard = runWithHookGuard;
        this.maxInFlightCaps = maxInFlightCaps;
        this.onSearchProviderRegister = onSearchProviderRegister;
        this.onExit = onExit;
        this.capTimeoutMs = capTimeoutMs;
        this.livenessTimeoutMs = livenessTimeoutMs;
        this.onUnresponsive = onUnresponsive;
        this.livenessIntervalMs = livenessIntervalMs;
        this.channel.onMessage(message => this.handleMessage(message));
        this.channel.onExit(code => this.handleExit(code));
    }
    getOrCreateNetScopeId(sessionId) {
        const existing = this.sessionToNetScopeId.get(sessionId);
        if (existing !== undefined) {
            this.sessionToNetScopeId.delete(sessionId);
            this.sessionToNetScopeId.set(sessionId, existing);
            this.netScopeIdToSession.delete(existing);
            this.netScopeIdToSession.set(existing, sessionId);
            return existing;
        }
        while (this.sessionToNetScopeId.size >= MAX_NET_SCOPE_CACHE) {
            const oldestSession = this.sessionToNetScopeId.keys().next().value;
            if (oldestSession === undefined)
                break;
            const oldestToken = this.sessionToNetScopeId.get(oldestSession);
            this.sessionToNetScopeId.delete(oldestSession);
            if (oldestToken !== undefined)
                this.netScopeIdToSession.delete(oldestToken);
        }
        const token = (0, crypto_1.randomUUID)();
        this.sessionToNetScopeId.set(sessionId, token);
        this.netScopeIdToSession.set(token, sessionId);
        return token;
    }
    dispatchHook(options) {
        const waiting = this.pacedWaiting.get(pacedTally(options.event, options.waitForRoom));
        if (!waiting)
            return this.dispatchHookNow(options);
        const { data: fired, config, waitForRoom, onQueued, burstId, ...queued } = options;
        const clear = burstId === undefined ? undefined : `${options.sessionId ?? ''}\0${burstId}`;
        if (clear !== undefined && !this.pacedClearStarts.has(clear)) {
            this.pacedClearStarts.set(clear, Date.now());
            if (this.pacedClearStarts.size > MAX_NET_SCOPE_CACHE) {
                this.pacedClearStarts.delete(this.pacedClearStarts.keys().next().value);
            }
        }
        if (this.pacedTurns.size === 0 && [...this.pacedWaiting.values()].every(tally => tally.count === 0)) {
            this.pacedIdleAt = Date.now();
        }
        if (!waitForRoom && waiting.count >= exports.SANDBOX_MAX_QUEUED_HOOKS) {
            return Promise.resolve({ continue: true, error: `hook dispatch refused: ${pacedFull(waiting, 0)}` });
        }
        const lane = pacedHookLane(options.sessionId, fired);
        let payload;
        try {
            payload = (0, v8_1.serialize)({ data: fired, config });
        }
        catch (error) {
            return Promise.reject(error instanceof Error ? error : new Error(String(error)));
        }
        const bytes = payload.length;
        const enqueue = () => {
            waiting.count++;
            waiting.bytes += bytes;
            let endTurn;
            const turn = new Promise(resolve => (endTurn = resolve));
            const dispatched = this.pacedHooks[lane].then(() => {
                waiting.count--;
                waiting.bytes -= bytes;
                waiting.roomWaiters = waiting.roomWaiters.filter(letIn => !letIn());
                const copy = (0, v8_1.deserialize)(payload);
                payload = undefined;
                return this.dispatchHookNow({ ...queued, ...copy }, endTurn);
            });
            void dispatched.catch(() => endTurn());
            this.pacedHooks[lane] = turn;
            onQueued?.();
            return dispatched;
        };
        const full = pacedFull(waiting, bytes);
        if (full === undefined)
            return enqueue();
        if (!waitForRoom)
            return Promise.resolve({ continue: true, error: `hook dispatch refused: ${full}` });
        if (Date.now() - this.pacedMovedAt(clear) >= queued.timeoutMs) {
            return Promise.resolve({
                continue: true,
                error: `hook dispatch refused: ${full} and the plugin returned nothing in ${queued.timeoutMs}ms`,
            });
        }
        return new Promise(resolve => {
            const since = Date.now();
            let timer;
            const expire = () => {
                const left = this.pacedMovedAt(clear) + queued.timeoutMs - Date.now();
                if (left > 0) {
                    timer = setTimeout(expire, left);
                    return;
                }
                waiting.roomWaiters = waiting.roomWaiters.filter(other => other !== letIn);
                const reason = pacedFull(waiting, bytes);
                resolve({ continue: true, error: `hook dispatch refused: ${reason} after waiting ${Date.now() - since}ms` });
            };
            timer = setTimeout(expire, queued.timeoutMs);
            const letIn = () => {
                if (pacedFull(waiting, bytes) !== undefined)
                    return false;
                clearTimeout(timer);
                resolve(enqueue());
                return true;
            };
            waiting.roomWaiters.push(letIn);
        });
    }
    pacedMovedAt(clear) {
        const started = clear === undefined ? 0 : (this.pacedClearStarts.get(clear) ?? 0);
        return Math.max(this.pacedResultAt, this.pacedIdleAt, started);
    }
    startTurn(onEnd) {
        let ceiling;
        const end = () => {
            if (!this.pacedTurns.delete(end))
                return;
            clearTimeout(ceiling);
            onEnd();
        };
        this.pacedTurns.add(end);
        if (this.capTimeoutMs !== undefined)
            ceiling = setTimeout(end, this.capTimeoutMs * SEND_CAP_TIMEOUT_FACTOR);
        return end;
    }
    dispatchHookNow(options, endTurn) {
        if (this.dead || this.terminated) {
            endTurn?.();
            return Promise.resolve({ continue: true, error: 'plugin worker is no longer running' });
        }
        const { event, data, sessionId, source, config, failClosed, onTimeout, timeoutMs } = options;
        const id = this.nextId++;
        const dispatchId = (0, crypto_1.randomUUID)();
        const netScopeId = sessionId && sessionId !== '*' ? this.getOrCreateNetScopeId(sessionId) : undefined;
        const inFlight = [...new Set([...(options.inFlight ?? []), event])];
        this.inFlightDispatches.set(dispatchId, {
            context: { sessionId },
            hookEvent: event,
            inFlight,
            kind: 'hook',
            sendSeq: 0,
            activeCaps: new Set(),
        });
        let fail;
        const pending = new Promise((resolve, reject) => {
            let released = false;
            const turn = endTurn && this.startTurn(endTurn);
            const release = () => {
                if (released)
                    return;
                released = true;
                this.lateHookClaims.delete(id);
                this.inFlightDispatches.delete(dispatchId);
                turn?.();
            };
            const settle = (result) => {
                release();
                resolve(result);
            };
            const timer = setTimeout(() => {
                onTimeout?.();
                this.probeLiveness();
                resolve({ continue: true, error: `hook timed out after ${timeoutMs}ms` });
                this.holdLateClaim(id, release);
            }, timeoutMs);
            this.hookPending.set(id, { resolve: settle, timer, paced: endTurn !== undefined });
            fail = error => {
                clearTimeout(timer);
                this.hookPending.delete(id);
                release();
                reject(error instanceof Error ? error : new Error(String(error)));
            };
        });
        try {
            this.channel.postMessage({
                kind: 'hook',
                id,
                dispatchId,
                ...(netScopeId ? { netScopeId } : {}),
                event,
                data,
                sessionId,
                source,
                config,
                inFlight,
                ...(failClosed ? { failClosed: true } : {}),
            });
        }
        catch (error) {
            fail(error);
        }
        return pending;
    }
    holdLateClaim(id, release) {
        this.lateHookClaims.set(id, release);
        if (this.lateHookClaims.size <= MAX_LATE_HOOK_CLAIMS)
            return;
        const [oldest, giveBack] = this.lateHookClaims.entries().next().value;
        const waiter = this.hookPending.get(oldest);
        if (waiter)
            clearTimeout(waiter.timer);
        this.hookPending.delete(oldest);
        giveBack();
    }
    dispatchWebhook(options) {
        if (this.dead)
            return Promise.resolve({ ok: false, status: 502 });
        const id = this.nextId++;
        const dispatchId = (0, crypto_1.randomUUID)();
        const effectiveDedupId = options.dedupKey ?? options.deliveryId;
        const deliveryKey = effectiveDedupId ? `${options.instanceId}:${options.route}:${effectiveDedupId}` : undefined;
        const dispatchEntry = {
            context: { sessionId: options.sessionId, instanceId: options.instanceId },
            kind: 'webhook',
            deadlineAt: Date.now() + options.timeoutMs,
            deliveryKey,
            sendSeq: 0,
            activeCaps: new Set(),
        };
        this.inFlightDispatches.set(dispatchId, dispatchEntry);
        return new Promise((resolve, reject) => {
            const settle = (result) => {
                this.inFlightDispatches.delete(dispatchId);
                resolve(result);
            };
            const timeOut = () => {
                const timeoutReason = new Error(`webhook dispatch timed out after ${options.timeoutMs}ms`);
                for (const cap of dispatchEntry.activeCaps)
                    cap.expire?.(timeoutReason);
                dispatchEntry.activeCaps.clear();
                if (!this.webhookPending.delete(id))
                    return;
                clearTimeout(timer);
                this.inFlightDispatches.delete(dispatchId);
                options.onTimeout?.();
                this.probeLiveness();
                resolve({ ok: false, status: 504 });
            };
            dispatchEntry.timeOut = timeOut;
            const timer = setTimeout(timeOut, options.timeoutMs);
            this.webhookPending.set(id, { resolve: settle, timer });
            try {
                this.channel.postMessage({
                    kind: 'webhook',
                    id,
                    dispatchId,
                    instanceId: options.instanceId,
                    route: options.route,
                    method: options.method,
                    headers: options.headers,
                    query: options.query,
                    body: options.body,
                    rawBody: options.rawBody,
                    verified: options.verified,
                    deliveryId: options.deliveryId,
                    sessionId: options.sessionId,
                    config: options.config,
                });
            }
            catch (error) {
                clearTimeout(timer);
                this.webhookPending.delete(id);
                this.inFlightDispatches.delete(dispatchId);
                reject(error instanceof Error ? error : new Error(String(error)));
            }
        });
    }
    dispatchSearch(options) {
        if (this.dead)
            return Promise.resolve({ ok: false, error: 'plugin worker is no longer running' });
        const id = this.nextId++;
        return new Promise(resolve => {
            const timer = setTimeout(() => {
                this.searchPending.delete(id);
                this.probeLiveness();
                resolve({ ok: false, error: 'search timed out' });
            }, options.timeoutMs);
            this.searchPending.set(id, { resolve, timer });
            this.channel.postMessage({ kind: 'search', id, query: options.query });
        });
    }
    load(mainPath, context, timeoutMs) {
        return new Promise((resolve, reject) => {
            if (this.dead)
                return reject(new Error('plugin worker is no longer running'));
            if (this.ready)
                return resolve();
            const waiter = {
                resolve,
                reject,
            };
            if (timeoutMs !== undefined) {
                waiter.timer = setTimeout(() => {
                    const index = this.readyWaiters.indexOf(waiter);
                    if (index !== -1)
                        this.readyWaiters.splice(index, 1);
                    reject(new Error(`plugin worker load timed out after ${timeoutMs}ms`));
                }, timeoutMs);
            }
            this.readyWaiters.push(waiter);
            this.channel.postMessage(context ? { kind: 'load', mainPath, context } : { kind: 'load', mainPath });
        });
    }
    runLifecycle(method, timeoutMs) {
        return new Promise((resolve, reject) => {
            if (this.dead)
                return reject(new Error('plugin worker is no longer running'));
            const id = this.nextId++;
            const entry = {
                resolve,
                reject,
            };
            if (timeoutMs !== undefined) {
                entry.timer = setTimeout(() => {
                    this.pending.delete(id);
                    reject(new Error(`plugin worker lifecycle '${method}' timed out after ${timeoutMs}ms`));
                }, timeoutMs);
            }
            this.pending.set(id, entry);
            this.channel.postMessage({ kind: 'lifecycle', id, method });
        });
    }
    sendConfigChange(config) {
        if (this.dead)
            return;
        this.channel.postMessage({ kind: 'config-change', config });
    }
    healthCheck(timeoutMs) {
        if (this.dead)
            return Promise.resolve({ healthy: false, message: 'plugin worker is no longer running' });
        const id = this.nextId++;
        return new Promise(resolve => {
            const timer = setTimeout(() => {
                this.healthPending.delete(id);
                this.probeLiveness();
                resolve({ healthy: false, message: 'health check timed out' });
            }, timeoutMs);
            this.healthPending.set(id, { resolve, timer });
            this.channel.postMessage({ kind: 'health-check', id });
        });
    }
    probeLiveness() {
        if (this.livenessTimeoutMs === undefined || !this.onUnresponsive)
            return;
        if (this.dead || this.terminated || this.probe || this.unresponsiveReported)
            return;
        const id = this.nextId++;
        this.armProbe(id);
        this.channel.postMessage({ kind: 'ping', id });
    }
    armProbe(id) {
        if (this.probe)
            clearTimeout(this.probe.timer);
        const timer = setTimeout(() => setImmediate(() => {
            if (this.probe?.timer !== timer)
                return;
            this.probe = undefined;
            if (this.dead || this.terminated || this.unresponsiveReported)
                return;
            this.unresponsiveReported = true;
            this.onUnresponsive?.();
        }), this.livenessTimeoutMs);
        this.probe = { id, timer };
    }
    startIdleLivenessMonitor() {
        if (this.idleLivenessTimer ||
            this.livenessIntervalMs <= 0 ||
            this.livenessTimeoutMs === undefined ||
            !this.onUnresponsive ||
            this.dead ||
            this.terminated) {
            return;
        }
        const timer = setInterval(() => {
            if (this.dead || this.terminated || this.unresponsiveReported) {
                this.stopIdleLivenessMonitor();
                return;
            }
            if (this.probe)
                return;
            if (Date.now() - this.lastWorkerActivityAt >= this.livenessIntervalMs) {
                this.probeLiveness();
            }
        }, this.livenessIntervalMs);
        timer.unref?.();
        this.idleLivenessTimer = timer;
    }
    stopIdleLivenessMonitor() {
        if (this.idleLivenessTimer) {
            clearInterval(this.idleLivenessTimer);
            this.idleLivenessTimer = undefined;
        }
    }
    abortActiveCaps(reason) {
        const entries = [...this.activeCaps];
        this.activeCaps.clear();
        for (const entry of entries) {
            if (!entry.controller.signal.aborted)
                entry.controller.abort(reason);
            entry.cancel?.(reason);
        }
    }
    terminate() {
        this.terminated = true;
        for (const end of [...this.pacedTurns])
            end();
        this.stopIdleLivenessMonitor();
        this.abortActiveCaps(new Error('plugin worker terminated'));
        this.inFlightDispatches.clear();
        this.sessionToNetScopeId.clear();
        this.netScopeIdToSession.clear();
        return this.channel.terminate();
    }
    handleMessage(message) {
        if (typeof message !== 'object' || message === null)
            return;
        try {
            this.routeMessage(message);
        }
        catch (error) {
            logger.warn(`Dropped a malformed sandbox worker message: ${error instanceof Error ? error.message : String(error)}`, { action: 'sandbox_worker_message_dropped' });
        }
    }
    routeMessage(message) {
        if (message.kind === 'ready' || message.kind === 'pong' || PROGRESS_KINDS.has(message.kind)) {
            this.lastWorkerActivityAt = Date.now();
        }
        if (this.probe && PROGRESS_KINDS.has(message.kind))
            this.armProbe(this.probe.id);
        switch (message.kind) {
            case 'ready':
                this.ready = true;
                this.startIdleLivenessMonitor();
                this.drain(this.readyWaiters, w => {
                    if (w.timer)
                        clearTimeout(w.timer);
                    w.resolve();
                });
                break;
            case 'error': {
                const text = workerText(message.error);
                this.lastWorkerError = text.replace(/\s+/g, ' ').slice(0, MAX_WORKER_ERROR_CHARS);
                const error = new Error(text);
                this.drain(this.readyWaiters, w => {
                    if (w.timer)
                        clearTimeout(w.timer);
                    w.reject(error);
                });
                break;
            }
            case 'lifecycle-result': {
                const waiter = this.pending.get(message.id);
                if (!waiter)
                    return;
                this.pending.delete(message.id);
                if (waiter.timer)
                    clearTimeout(waiter.timer);
                if (message.ok)
                    waiter.resolve();
                else
                    waiter.reject(new Error(workerText(message.error)));
                break;
            }
            case 'cap':
                void this.handleCapRequest(message);
                break;
            case 'hook-subscribe':
                this.onHookSubscribe?.(message.event, message.priority);
                break;
            case 'webhook-subscribe':
                this.onWebhookSubscribe?.(message.route);
                break;
            case 'log':
                this.onLog?.(message.level, message.message, message.meta);
                break;
            case 'hook-result': {
                const waiter = this.hookPending.get(message.id);
                if (!waiter)
                    return;
                if (waiter.paced)
                    this.pacedResultAt = Date.now();
                this.hookPending.delete(message.id);
                clearTimeout(waiter.timer);
                if (typeof message.continue !== 'boolean') {
                    waiter.resolve({ continue: true, error: 'malformed hook-result: continue must be a boolean' });
                    break;
                }
                const result = { continue: message.continue };
                if (message.data !== undefined)
                    result.data = message.data;
                if (message.error !== undefined) {
                    const formatted = workerText(message.error);
                    result.error = formatted.trim().length > 0 ? formatted : 'sandbox hook failed';
                }
                waiter.resolve(result);
                break;
            }
            case 'webhook-result': {
                const waiter = this.webhookPending.get(message.id);
                if (!waiter)
                    return;
                this.webhookPending.delete(message.id);
                clearTimeout(waiter.timer);
                waiter.resolve({
                    ok: message.error == null,
                    status: message.status,
                    headers: message.headers,
                    body: message.body,
                    error: message.error == null ? undefined : workerText(message.error),
                });
                break;
            }
            case 'health-result': {
                const waiter = this.healthPending.get(message.id);
                if (!waiter)
                    return;
                this.healthPending.delete(message.id);
                clearTimeout(waiter.timer);
                waiter.resolve({
                    healthy: message.healthy === true,
                    message: message.message === undefined ? undefined : workerText(message.message),
                });
                break;
            }
            case 'pong':
                if (this.probe?.id === message.id) {
                    clearTimeout(this.probe.timer);
                    this.probe = undefined;
                }
                break;
            case 'search-provider-register':
                this.onSearchProviderRegister?.();
                break;
            case 'search-result': {
                const waiter = this.searchPending.get(message.id);
                if (!waiter)
                    return;
                this.searchPending.delete(message.id);
                clearTimeout(waiter.timer);
                if (message.ok)
                    waiter.resolve({ ok: true, results: message.results });
                else
                    waiter.resolve({ ok: false, error: workerText(message.error) });
                break;
            }
        }
    }
    async handleCapRequest(message) {
        if (this.dead || this.terminated)
            return;
        if (typeof message.verb !== 'string') {
            this.channel.postMessage({ kind: 'cap-result', id: message.id, ok: false, error: NON_STRING_WORKER_VALUE });
            return;
        }
        if (this.maxInFlightCaps !== undefined && this.inFlightCaps >= this.maxInFlightCaps) {
            this.channel.postMessage({
                kind: 'cap-result',
                id: message.id,
                ok: false,
                error: `capability call rejected: too many concurrent capability calls (limit ${this.maxInFlightCaps})`,
            });
            return;
        }
        if (this.maxInFlightCaps !== undefined &&
            this.inFlightCaps + this.unsettledTimedOutCaps >= this.maxInFlightCaps * 2) {
            this.channel.postMessage({
                kind: 'cap-result',
                id: message.id,
                ok: false,
                error: `capability call rejected: too many unsettled timed-out capability calls (limit ${this.maxInFlightCaps * 2})`,
            });
            return;
        }
        if (!this.capDispatcher) {
            this.channel.postMessage({ kind: 'cap-result', id: message.id, ok: false, error: 'no capability dispatcher' });
            return;
        }
        let dispatchEntry;
        let dispatchContext;
        if (message.dispatchId !== undefined) {
            if (typeof message.dispatchId !== 'string' || !this.inFlightDispatches.has(message.dispatchId)) {
                this.channel.postMessage({
                    kind: 'cap-result',
                    id: message.id,
                    ok: false,
                    error: 'capability call rejected: unknown or expired dispatch context',
                });
                return;
            }
            dispatchEntry = this.inFlightDispatches.get(message.dispatchId);
            dispatchContext = dispatchEntry?.context;
        }
        else if (message.verb === 'net.fetch' && message.netScopeId !== undefined) {
            if (typeof message.netScopeId !== 'string' || !this.netScopeIdToSession.has(message.netScopeId)) {
                this.channel.postMessage({
                    kind: 'cap-result',
                    id: message.id,
                    ok: false,
                    error: 'capability call rejected: unknown or expired net scope context',
                });
                return;
            }
            dispatchContext = { sessionId: this.netScopeIdToSession.get(message.netScopeId) };
        }
        const controller = new AbortController();
        let cancelledByTeardown = false;
        const capEntry = {
            controller,
            cancel: () => {
                cancelledByTeardown = true;
            },
        };
        this.activeCaps.add(capEntry);
        dispatchEntry?.activeCaps.add(capEntry);
        this.inFlightCaps++;
        try {
            const dispatcher = this.capDispatcher;
            const run = () => dispatcher(message.verb, message.args, dispatchContext, controller.signal);
            const guardedEvents = dispatchEntry?.inFlight ? [...dispatchEntry.inFlight] : [];
            const execute = () => this.runWithHookGuard && guardedEvents.length > 0 ? this.runWithHookGuard(guardedEvents, run) : run();
            const work = dispatchEntry?.kind === 'webhook' && protocol_1.SEND_CAP_VERBS.has(message.verb)
                ? this.runWebhookSendWithDedup(dispatchEntry, message.dispatchId, message.verb, message.args, execute)
                : execute();
            const result = await this.withCapTimeout(message.verb, work, capEntry, () => {
                cancelledByTeardown = true;
            }, dispatchEntry?.kind === 'webhook' ? dispatchEntry : undefined);
            if (!cancelledByTeardown && !this.dead && !this.terminated) {
                this.channel.postMessage({ kind: 'cap-result', id: message.id, ok: true, result });
            }
        }
        catch (error) {
            if (!cancelledByTeardown && !this.dead && !this.terminated) {
                this.channel.postMessage({
                    kind: 'cap-result',
                    id: message.id,
                    ok: false,
                    error: error instanceof Error ? error.message : String(error),
                });
            }
        }
        finally {
            this.activeCaps.delete(capEntry);
            dispatchEntry?.activeCaps.delete(capEntry);
            this.inFlightCaps--;
        }
    }
    runWebhookSendWithDedup(dispatchEntry, dispatchId, verb, args, execute) {
        const firstArg = args[0];
        const explicitKey = typeof firstArg?.idempotencyKey === 'string' && firstArg.idempotencyKey.length > 0
            ? firstArg.idempotencyKey
            : undefined;
        const dedupKey = explicitKey
            ? `explicit:${dispatchEntry.deliveryKey ?? dispatchId}:${verb}:${explicitKey}`
            : dispatchEntry.deliveryKey
                ? `auto:${dispatchEntry.deliveryKey}:${verb}:${dispatchEntry.sendSeq++}`
                : undefined;
        if (!dedupKey)
            return execute();
        const now = Date.now();
        for (const [k, v] of this.webhookSendDedups) {
            if (v.expiresAt <= now && !v.pending)
                this.webhookSendDedups.delete(k);
        }
        const startFresh = () => {
            while (this.webhookSendDedups.size >= WEBHOOK_SEND_DEDUP_MAX) {
                const oldest = this.webhookSendDedups.keys().next().value;
                if (oldest === undefined)
                    break;
                this.webhookSendDedups.delete(oldest);
            }
            const record = {
                expiresAt: Date.now() + WEBHOOK_SEND_DEDUP_TTL_MS,
                hasResolved: false,
            };
            const tracked = execute().then(value => {
                record.hasResolved = true;
                record.value = value;
                record.pending = undefined;
                return value;
            }, err => {
                if (this.webhookSendDedups.get(dedupKey) === record) {
                    this.webhookSendDedups.delete(dedupKey);
                }
                record.pending = undefined;
                throw err;
            });
            tracked.catch(() => undefined);
            record.pending = tracked;
            this.webhookSendDedups.set(dedupKey, record);
            return tracked;
        };
        const existing = this.webhookSendDedups.get(dedupKey);
        if (existing && existing.expiresAt > now) {
            if (existing.hasResolved)
                return Promise.resolve(existing.value);
            if (existing.pending) {
                return existing.pending.catch(() => startFresh());
            }
        }
        return startFresh();
    }
    withCapTimeout(verb, work, entry, onTeardownCancel, webhookDispatch) {
        const configuredTimeoutMs = this.capTimeoutMs === undefined
            ? undefined
            : protocol_1.SEND_CAP_VERBS.has(verb)
                ? this.capTimeoutMs * SEND_CAP_TIMEOUT_FACTOR
                : this.capTimeoutMs;
        const deadlineAt = webhookDispatch?.deadlineAt;
        const remainingMs = deadlineAt !== undefined ? Math.max(0, deadlineAt - Date.now()) : undefined;
        const timeoutMs = configuredTimeoutMs !== undefined && remainingMs !== undefined
            ? Math.min(configuredTimeoutMs, remainingMs)
            : (configuredTimeoutMs ?? remainingMs);
        if (timeoutMs === undefined)
            return work;
        return new Promise((resolve, reject) => {
            let settled = false;
            const expire = (reason) => {
                if (settled)
                    return;
                settled = true;
                entry.cancel = undefined;
                clearTimeout(timer);
                this.activeCaps.delete(entry);
                this.unsettledTimedOutCaps++;
                if (!entry.controller.signal.aborted)
                    entry.controller.abort(reason);
                work.then(() => {
                    this.unsettledTimedOutCaps = Math.max(0, this.unsettledTimedOutCaps - 1);
                    if (!this.dead && !this.terminated) {
                        this.onLog?.('warn', `capability '${verb}' settled after the ${timeoutMs}ms host timeout; its late result was discarded`, { action: 'sandbox_cap_late_settle', verb });
                    }
                }, (error) => {
                    this.unsettledTimedOutCaps = Math.max(0, this.unsettledTimedOutCaps - 1);
                    if (!this.dead && !this.terminated) {
                        this.onLog?.('warn', `capability '${verb}' failed after the ${timeoutMs}ms host timeout: ${error instanceof Error ? error.message : String(error)}`, { action: 'sandbox_cap_late_settle', verb });
                    }
                });
                reject(reason);
            };
            const timer = setTimeout(() => {
                if (timeoutMs === remainingMs)
                    webhookDispatch?.timeOut?.();
                expire(new Error(`capability '${verb}' timed out after ${timeoutMs}ms`));
            }, timeoutMs);
            timer.unref?.();
            entry.expire = expire;
            entry.cancel = (reason) => {
                if (settled)
                    return;
                settled = true;
                entry.cancel = undefined;
                onTeardownCancel?.();
                clearTimeout(timer);
                work.then(() => undefined, () => undefined);
                reject(reason);
            };
            work.then(result => {
                if (settled)
                    return;
                settled = true;
                entry.cancel = undefined;
                clearTimeout(timer);
                resolve(result);
            }, (error) => {
                if (settled)
                    return;
                settled = true;
                entry.cancel = undefined;
                clearTimeout(timer);
                reject(error instanceof Error ? error : new Error(String(error)));
            });
        });
    }
    handleExit(code) {
        this.dead = true;
        this.stopIdleLivenessMonitor();
        this.abortActiveCaps(new Error(`plugin worker exited (code ${code})`));
        this.inFlightDispatches.clear();
        this.sessionToNetScopeId.clear();
        this.netScopeIdToSession.clear();
        if (this.probe) {
            clearTimeout(this.probe.timer);
            this.probe = undefined;
        }
        const error = new Error(`plugin worker exited unexpectedly (code ${code})${this.lastWorkerError ? `: ${this.lastWorkerError}` : ''}`);
        this.drain(this.readyWaiters, w => {
            if (w.timer)
                clearTimeout(w.timer);
            w.reject(error);
        });
        this.pending.forEach(waiter => {
            if (waiter.timer)
                clearTimeout(waiter.timer);
            waiter.reject(error);
        });
        this.pending.clear();
        this.healthPending.forEach(({ resolve, timer }) => {
            clearTimeout(timer);
            resolve({ healthy: false, message: 'plugin worker exited' });
        });
        this.healthPending.clear();
        this.hookPending.forEach(({ resolve, timer }) => {
            clearTimeout(timer);
            resolve({ continue: true, error: 'plugin worker exited during hook dispatch' });
        });
        this.hookPending.clear();
        this.webhookPending.forEach(({ resolve, timer }) => {
            clearTimeout(timer);
            resolve({ ok: false, status: 502 });
        });
        this.webhookPending.clear();
        this.searchPending.forEach(({ resolve, timer }) => {
            clearTimeout(timer);
            resolve({ ok: false, error: 'plugin worker exited' });
        });
        this.searchPending.clear();
        this.onExit?.(code, this.terminated, this.lastWorkerError);
    }
    drain(waiters, fn) {
        const current = waiters.splice(0, waiters.length);
        current.forEach(fn);
    }
}
exports.PluginWorkerHost = PluginWorkerHost;
//# sourceMappingURL=plugin-worker-host.js.map