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
var HookManager_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.HookManager = exports.HookExecutionError = exports.HOOK_DISPATCH_SYMBOL = exports.HOOK_BURST_SYMBOL = exports.HOOK_WAIT_FOR_ROOM_SYMBOL = exports.HOOK_FAIL_CLOSED_SYMBOL = exports.PRE_EGRESS_HOOK_EVENTS = void 0;
exports.normalizeHookPriority = normalizeHookPriority;
exports.safeFormatHookError = safeFormatHookError;
exports.cloneHookData = cloneHookData;
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const logger_service_1 = require("../../common/services/logger.service");
const node_async_hooks_1 = require("node:async_hooks");
const node_util_1 = require("node:util");
exports.PRE_EGRESS_HOOK_EVENTS = new Set(['message:sending', 'webhook:before']);
const MAX_ECHO_ORIGIN_ENTRIES = 10_000;
const ECHO_ORIGIN_TTL_MS = 5 * 60_000;
exports.HOOK_FAIL_CLOSED_SYMBOL = Symbol('openwa.hookFailClosed');
exports.HOOK_WAIT_FOR_ROOM_SYMBOL = Symbol('openwa.hookWaitForRoom');
exports.HOOK_BURST_SYMBOL = Symbol('openwa.hookBurst');
exports.HOOK_DISPATCH_SYMBOL = Symbol('openwa.hookDispatch');
class HookExecutionError extends Error {
    pluginId;
    event;
    constructor(pluginId, event, cause) {
        const suffix = cause !== undefined ? `: ${safeFormatHookError(cause)}` : '';
        super(`Hook '${event}' failed in plugin '${pluginId}'${suffix}`, cause !== undefined ? { cause } : undefined);
        this.pluginId = pluginId;
        this.event = event;
        this.name = 'HookExecutionError';
    }
}
exports.HookExecutionError = HookExecutionError;
function normalizeHookPriority(priority) {
    return typeof priority === 'number' && Number.isFinite(priority) ? priority : 100;
}
function isPlainObject(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return false;
    const proto = Object.getPrototypeOf(value);
    return proto === null || Object.getPrototypeOf(proto) === null;
}
function deepCloneFallback(value, seen) {
    if (value === null || typeof value !== 'object')
        return value;
    if (seen.has(value))
        return seen.get(value);
    if (Array.isArray(value)) {
        const copy = [];
        seen.set(value, copy);
        for (const item of value) {
            copy.push(deepCloneFallback(item, seen));
        }
        return copy;
    }
    if (Buffer.isBuffer(value)) {
        return Buffer.from(value);
    }
    if (value instanceof Date) {
        return new Date(value.getTime());
    }
    if (value instanceof RegExp) {
        return new RegExp(value.source, value.flags);
    }
    if (!isPlainObject(value)) {
        return value;
    }
    const copy = {};
    seen.set(value, copy);
    for (const [key, entry] of Object.entries(value)) {
        Object.defineProperty(copy, key, {
            value: deepCloneFallback(entry, seen),
            enumerable: true,
            writable: true,
            configurable: true,
        });
    }
    return copy;
}
function safeFormatHookError(error, fallback = 'hook handler error', seen = new WeakSet()) {
    if (error === undefined)
        return fallback;
    if (typeof error === 'string') {
        return error.trim().length > 0 ? error : fallback;
    }
    if (error instanceof Error) {
        if (seen.has(error))
            return fallback;
        seen.add(error);
        let message = '';
        try {
            if (typeof error.message === 'string')
                message = error.message;
        }
        catch {
            message = '';
        }
        if (message.trim().length > 0)
            return message;
        let name = '';
        try {
            if (typeof error.name === 'string')
                name = error.name.trim();
        }
        catch {
            name = '';
        }
        try {
            if (error instanceof AggregateError && Array.isArray(error.errors) && error.errors.length > 0) {
                const parts = error.errors
                    .slice(0, 5)
                    .map(sub => safeFormatHookError(sub, '', seen))
                    .filter(part => part.length > 0);
                if (parts.length > 0)
                    return `${name || 'AggregateError'}: ${parts.join('; ')}`;
            }
        }
        catch {
        }
        return name.length > 0 ? name : fallback;
    }
    if (error === null ||
        typeof error === 'number' ||
        typeof error === 'boolean' ||
        typeof error === 'bigint' ||
        typeof error === 'symbol') {
        return String(error);
    }
    try {
        const text = `${error}`;
        return text.trim().length > 0 ? text : fallback;
    }
    catch {
        return '[unprintable error]';
    }
}
function cloneHookData(value) {
    if (value === null || typeof value !== 'object')
        return value;
    try {
        return structuredClone(value);
    }
    catch {
        return deepCloneFallback(value, new WeakMap());
    }
}
let HookManager = HookManager_1 = class HookManager {
    configService;
    logger = (0, logger_service_1.createLogger)(HookManager_1.name);
    hooks = new Map();
    pluginHooks = new Map();
    inFlightEvents = new node_async_hooks_1.AsyncLocalStorage();
    echoOrigins = new Map();
    pendingEchoOriginSends = new Map();
    nextHookId = 0;
    constructor(configService) {
        this.configService = configService;
    }
    isPreEgressFailClosed() {
        const configured = this.configService?.get('hooks.preEgressFailClosed');
        if (typeof configured === 'boolean')
            return configured;
        if (typeof configured === 'string')
            return configured.trim().toLowerCase() === 'true';
        return process.env.HOOK_PRE_EGRESS_FAIL_CLOSED?.trim().toLowerCase() === 'true';
    }
    register(pluginId, event, handler, priority = 100) {
        const id = `${pluginId}:${event}:${this.nextHookId++}`;
        const registration = {
            id,
            pluginId,
            event,
            handler,
            priority: normalizeHookPriority(priority),
        };
        if (!this.hooks.has(event)) {
            this.hooks.set(event, []);
        }
        this.hooks.get(event).push(registration);
        this.hooks.get(event).sort((a, b) => a.priority - b.priority);
        if (!this.pluginHooks.has(pluginId)) {
            this.pluginHooks.set(pluginId, new Set());
        }
        this.pluginHooks.get(pluginId).add(id);
        this.logger.debug(`Hook registered: ${event} by ${pluginId} (priority: ${registration.priority})`);
        return id;
    }
    unregister(hookId) {
        for (const registrations of this.hooks.values()) {
            const index = registrations.findIndex(r => r.id === hookId);
            if (index !== -1) {
                const registration = registrations[index];
                registrations.splice(index, 1);
                const pluginHookIds = this.pluginHooks.get(registration.pluginId);
                if (pluginHookIds) {
                    pluginHookIds.delete(hookId);
                }
                this.logger.debug(`Hook unregistered: ${hookId}`);
                return;
            }
        }
    }
    setPriority(hookId, priority) {
        for (const registrations of this.hooks.values()) {
            const registration = registrations.find(r => r.id === hookId);
            if (!registration)
                continue;
            registration.priority = normalizeHookPriority(priority);
            registrations.sort((a, b) => a.priority - b.priority);
            return;
        }
    }
    unregisterPlugin(pluginId) {
        const hookIds = this.pluginHooks.get(pluginId);
        if (!hookIds)
            return;
        for (const [eventKey, registrations] of this.hooks.entries()) {
            const filtered = registrations.filter(r => r.pluginId !== pluginId);
            this.hooks.set(eventKey, filtered);
        }
        this.pluginHooks.delete(pluginId);
        this.logger.debug(`Unregistered all hooks for plugin: ${pluginId}`);
    }
    unregisterPluginExcept(pluginId, keepEvents) {
        const hookIds = this.pluginHooks.get(pluginId);
        if (!hookIds)
            return;
        const remainingIds = new Set();
        for (const [eventKey, registrations] of this.hooks.entries()) {
            if (keepEvents.has(eventKey)) {
                for (const registration of registrations) {
                    if (registration.pluginId === pluginId)
                        remainingIds.add(registration.id);
                }
                continue;
            }
            const filtered = registrations.filter(r => r.pluginId !== pluginId);
            this.hooks.set(eventKey, filtered);
        }
        if (remainingIds.size === 0) {
            this.pluginHooks.delete(pluginId);
        }
        else {
            this.pluginHooks.set(pluginId, remainingIds);
        }
        this.logger.debug(`Unregistered non-retained hooks for plugin: ${pluginId}`);
    }
    getPluginHookIds(pluginId) {
        return new Set(this.pluginHooks.get(pluginId) ?? []);
    }
    unregisterPluginHookIds(pluginId, hookIds) {
        if (hookIds.size === 0)
            return;
        const tracked = this.pluginHooks.get(pluginId);
        if (!tracked)
            return;
        for (const [eventKey, registrations] of this.hooks.entries()) {
            const filtered = registrations.filter(r => !(r.pluginId === pluginId && hookIds.has(r.id)));
            if (filtered.length !== registrations.length) {
                this.hooks.set(eventKey, filtered);
            }
        }
        for (const id of hookIds) {
            tracked.delete(id);
        }
        if (tracked.size === 0) {
            this.pluginHooks.delete(pluginId);
        }
    }
    unregisterPluginHooksNotIn(pluginId, keepHookIds) {
        if (keepHookIds.size === 0) {
            this.unregisterPlugin(pluginId);
            return;
        }
        const tracked = this.pluginHooks.get(pluginId);
        if (!tracked)
            return;
        const remainingIds = new Set();
        for (const [eventKey, registrations] of this.hooks.entries()) {
            const filtered = registrations.filter(r => {
                if (r.pluginId !== pluginId)
                    return true;
                if (keepHookIds.has(r.id)) {
                    remainingIds.add(r.id);
                    return true;
                }
                return false;
            });
            if (filtered.length !== registrations.length) {
                this.hooks.set(eventKey, filtered);
            }
        }
        if (remainingIds.size === 0) {
            this.pluginHooks.delete(pluginId);
        }
        else {
            this.pluginHooks.set(pluginId, remainingIds);
        }
    }
    async execute(event, data, options) {
        if (this.isInFlight(event)) {
            this.logger.warn(`Hook re-entrancy blocked: ${event} re-fired by a handler of the same event (source: ${options.source})`);
            return { continue: true, data };
        }
        return this.runInFlight([event], () => this.runHandlers(event, data, options));
    }
    runInFlight(events, fn) {
        const scope = new Set(events);
        const scopes = [...(this.inFlightEvents.getStore() ?? []).filter(parent => parent.size > 0), scope];
        return this.inFlightEvents.run(scopes, () => {
            let result;
            try {
                result = fn();
            }
            catch (error) {
                scope.clear();
                throw error;
            }
            if (node_util_1.types.isPromise(result)) {
                void Promise.prototype.then.call(result, () => scope.clear(), () => scope.clear());
            }
            else {
                scope.clear();
            }
            return result;
        });
    }
    isInFlight(event) {
        return this.inFlightEvents.getStore()?.some(scope => scope.has(event)) ?? false;
    }
    isEventInFlight(event) {
        return this.isInFlight(event);
    }
    beginEchoOriginSend(sessionId) {
        if (!sessionId)
            return () => undefined;
        let finish;
        const pending = new Promise(resolve => {
            finish = resolve;
        });
        let bucket = this.pendingEchoOriginSends.get(sessionId);
        if (!bucket) {
            bucket = new Set();
            this.pendingEchoOriginSends.set(sessionId, bucket);
        }
        bucket.add(pending);
        let released = false;
        return () => {
            if (released)
                return;
            released = true;
            const current = this.pendingEchoOriginSends.get(sessionId);
            if (current) {
                current.delete(pending);
                if (current.size === 0) {
                    this.pendingEchoOriginSends.delete(sessionId);
                }
            }
            finish();
        };
    }
    waitForPendingEchoOriginSends(sessionId) {
        if (!sessionId)
            return Promise.resolve();
        const bucket = this.pendingEchoOriginSends.get(sessionId);
        if (!bucket || bucket.size === 0)
            return Promise.resolve();
        return Promise.allSettled([...bucket]).then(() => undefined);
    }
    markEchoOrigin(sessionId, waMessageId) {
        if (!sessionId || !waMessageId)
            return;
        const now = Date.now();
        this.pruneExpiredEchoOrigins(now);
        const key = `${sessionId}\0${waMessageId}`;
        if (this.echoOrigins.has(key)) {
            this.echoOrigins.delete(key);
        }
        while (this.echoOrigins.size >= MAX_ECHO_ORIGIN_ENTRIES) {
            const oldest = this.echoOrigins.keys().next().value;
            if (oldest === undefined)
                break;
            this.echoOrigins.delete(oldest);
        }
        this.echoOrigins.set(key, now + ECHO_ORIGIN_TTL_MS);
    }
    consumeEchoOrigin(sessionId, waMessageId) {
        if (!sessionId || !waMessageId)
            return false;
        const now = Date.now();
        this.pruneExpiredEchoOrigins(now);
        const key = `${sessionId}\0${waMessageId}`;
        const expiresAt = this.echoOrigins.get(key);
        if (expiresAt === undefined)
            return false;
        this.echoOrigins.delete(key);
        return expiresAt > now;
    }
    pruneExpiredEchoOrigins(now) {
        for (const [key, expiresAt] of this.echoOrigins) {
            if (expiresAt > now)
                break;
            this.echoOrigins.delete(key);
        }
    }
    currentInFlight() {
        return [...new Set((this.inFlightEvents.getStore() ?? []).flatMap(scope => [...scope]))];
    }
    async runHandlers(event, data, options) {
        const registrations = [...(this.hooks.get(event) ?? [])];
        if (registrations.length === 0) {
            return { continue: true, data };
        }
        const failClosed = options.failClosed ?? (this.isPreEgressFailClosed() && exports.PRE_EGRESS_HOOK_EVENTS.has(event));
        let currentData = options.isolateData ? cloneHookData(data) : data;
        const ctx = {
            event,
            data: currentData,
            sessionId: options.sessionId,
            timestamp: new Date(),
            source: options.source,
        };
        Object.defineProperty(ctx, exports.HOOK_FAIL_CLOSED_SYMBOL, {
            value: failClosed,
            enumerable: false,
            configurable: false,
            writable: false,
        });
        Object.defineProperty(ctx, exports.HOOK_WAIT_FOR_ROOM_SYMBOL, { value: options.waitForRoom === true });
        Object.defineProperty(ctx, exports.HOOK_BURST_SYMBOL, { value: options.burstId });
        Object.defineProperty(ctx, exports.HOOK_DISPATCH_SYMBOL, { value: options.onDispatch });
        for (const registration of registrations) {
            let shouldContinue;
            let resultData;
            let resultError;
            try {
                ctx.data = options.isolateData ? cloneHookData(currentData) : currentData;
                const rawResult = await registration.handler(ctx);
                if (failClosed) {
                    if (rawResult === null || typeof rawResult !== 'object') {
                        throw new Error('hook handler returned an invalid result: continue must be a boolean');
                    }
                    const result = rawResult;
                    resultError = result.error;
                    if (resultError !== undefined) {
                        shouldContinue = true;
                        resultData = undefined;
                    }
                    else if (Array.isArray(rawResult) || typeof result.continue !== 'boolean') {
                        throw new Error('hook handler returned an invalid result: continue must be a boolean');
                    }
                    else {
                        shouldContinue = result.continue;
                        resultData = result.data;
                    }
                }
                else {
                    const result = rawResult;
                    shouldContinue = result.continue;
                    resultData = result.data;
                    resultError = result.error;
                }
            }
            catch (error) {
                this.logger.error(`Hook error in ${registration.pluginId} for ${event}: ${safeFormatHookError(error)}`);
                if (failClosed) {
                    throw new HookExecutionError(registration.pluginId, event, error);
                }
                continue;
            }
            if (resultError !== undefined && failClosed) {
                this.logger.error(`Hook error in ${registration.pluginId} for ${event}: ${safeFormatHookError(resultError)}`);
                throw new HookExecutionError(registration.pluginId, event, resultError);
            }
            if (resultError === undefined && resultData !== undefined) {
                if (options.accept && !options.accept(resultData)) {
                    this.logger.warn(`Hook result from ${registration.pluginId} for ${event} is not usable; keeping the previous data`);
                    if (failClosed) {
                        throw new HookExecutionError(registration.pluginId, event, new Error(`Hook result from ${registration.pluginId} for ${event} failed payload validation`));
                    }
                }
                else {
                    const adopted = resultData;
                    currentData = options.normalizeData ? options.normalizeData(adopted) : adopted;
                }
            }
            if (!shouldContinue) {
                this.logger.debug(`Hook chain stopped by ${registration.pluginId} at event ${event}`);
                return { continue: false, data: currentData };
            }
            if (resultError !== undefined) {
                this.logger.error(`Hook error in ${registration.pluginId} for ${event}: ${safeFormatHookError(resultError)}`);
            }
        }
        return { continue: true, data: currentData };
    }
    hasHooks(event) {
        const registrations = this.hooks.get(event);
        return registrations !== undefined && registrations.length > 0;
    }
    getHookCount(event) {
        return this.hooks.get(event)?.length || 0;
    }
    getRegisteredHooks() {
        const result = {};
        for (const [event, registrations] of this.hooks.entries()) {
            result[event] = registrations.map(r => ({
                pluginId: r.pluginId,
                priority: r.priority,
            }));
        }
        return result;
    }
    getPluginEvents(pluginId) {
        const events = [];
        for (const [event, registrations] of this.hooks.entries()) {
            if (registrations.some(r => r.pluginId === pluginId)) {
                events.push(event);
            }
        }
        return events;
    }
};
exports.HookManager = HookManager;
exports.HookManager = HookManager = HookManager_1 = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [config_1.ConfigService])
], HookManager);
//# sourceMappingURL=hook-manager.service.js.map