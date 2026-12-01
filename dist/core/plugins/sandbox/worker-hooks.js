"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WorkerHookRegistry = exports.hookOriginStore = exports.hookConfigStore = void 0;
exports.isThenable = isThenable;
const async_hooks_1 = require("async_hooks");
const hook_results_1 = require("../../hooks/hook-results");
exports.hookConfigStore = new async_hooks_1.AsyncLocalStorage();
exports.hookOriginStore = new async_hooks_1.AsyncLocalStorage();
function safeFormatWorkerHookError(error, fallback = 'hook handler error', seen = new WeakSet()) {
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
                    .map(sub => safeFormatWorkerHookError(sub, '', seen))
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
function isThenable(value) {
    return (value !== null &&
        (typeof value === 'object' || typeof value === 'function') &&
        typeof value.then === 'function');
}
class WorkerHookRegistry {
    post;
    handlers = new Map();
    constructor(post) {
        this.post = post;
    }
    register(event, handler, rawPriority = 100) {
        const priority = typeof rawPriority === 'number' && Number.isFinite(rawPriority) ? rawPriority : 100;
        const list = this.handlers.get(event);
        if (list) {
            const lowest = list[0].priority;
            list.push({ handler, priority });
            list.sort((a, b) => a.priority - b.priority);
            if (priority < lowest)
                this.post({ kind: 'hook-subscribe', event, priority });
            return;
        }
        this.handlers.set(event, [{ handler, priority }]);
        this.post({ kind: 'hook-subscribe', event, priority });
    }
    async handleHook(message) {
        const store = {
            config: message.config,
            inFlight: message.inFlight ?? [message.event],
            dispatchId: message.dispatchId,
            netScopeId: message.netScopeId,
        };
        const originScope = { event: message.event };
        const clearActiveDispatch = () => {
            store.inFlight = undefined;
            store.dispatchId = undefined;
            originScope.event = undefined;
        };
        try {
            await exports.hookConfigStore.run(store, () => exports.hookOriginStore.run(originScope, () => this.dispatch(message, clearActiveDispatch)));
        }
        finally {
            clearActiveDispatch();
        }
    }
    async dispatch(message, onBeforePost) {
        const list = this.handlers.get(message.event) ?? [];
        const check = hook_results_1.HOOK_RESULT_ACCEPT[message.event];
        const accept = check?.(message.data) ? check : undefined;
        const failClosed = message.failClosed === true;
        let data = message.data;
        let shouldContinue = true;
        let firstError;
        for (const { handler } of list) {
            try {
                const called = handler({
                    event: message.event,
                    data,
                    sessionId: message.sessionId,
                    source: message.source,
                    timestamp: new Date(),
                });
                const rawResult = isThenable(called) ? await called : called;
                if (failClosed) {
                    if (rawResult === null || typeof rawResult !== 'object') {
                        firstError ??= 'hook handler returned an invalid result: continue must be a boolean';
                        break;
                    }
                    const result = rawResult;
                    if (result.error !== undefined) {
                        firstError ??= safeFormatWorkerHookError(result.error);
                        break;
                    }
                    if (Array.isArray(rawResult) || typeof result.continue !== 'boolean') {
                        firstError ??= 'hook handler returned an invalid result: continue must be a boolean';
                        break;
                    }
                    if (result.data !== undefined) {
                        if (accept && !accept(result.data)) {
                            firstError ??= 'hook handler returned an unusable payload';
                            break;
                        }
                        data = result.data;
                    }
                    if (!result.continue) {
                        shouldContinue = false;
                        break;
                    }
                    continue;
                }
                const result = rawResult;
                if (result.error !== undefined) {
                    firstError ??= safeFormatWorkerHookError(result.error);
                    if (!result.continue) {
                        shouldContinue = false;
                        break;
                    }
                    continue;
                }
                if (result.data !== undefined) {
                    if (!accept || accept(result.data)) {
                        data = result.data;
                    }
                }
                if (!result.continue) {
                    shouldContinue = false;
                    break;
                }
            }
            catch (error) {
                firstError ??= safeFormatWorkerHookError(error);
                if (failClosed) {
                    break;
                }
            }
        }
        const result = {
            kind: 'hook-result',
            id: message.id,
            continue: shouldContinue,
            data,
        };
        if (firstError !== undefined)
            result.error = firstError;
        onBeforePost?.();
        try {
            this.post(result);
        }
        catch (error) {
            this.post({
                kind: 'hook-result',
                id: message.id,
                continue: shouldContinue,
                error: firstError ?? `hook result could not be sent: ${safeFormatWorkerHookError(error)}`,
            });
        }
    }
}
exports.WorkerHookRegistry = WorkerHookRegistry;
//# sourceMappingURL=worker-hooks.js.map