"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WebhookRegistry = void 0;
const worker_hooks_1 = require("./worker-hooks");
class WebhookRegistry {
    post;
    handlers = new Map();
    constructor(post) {
        this.post = post;
    }
    register(route, handler) {
        if (!this.handlers.has(route))
            this.post({ kind: 'webhook-subscribe', route });
        this.handlers.set(route, handler);
    }
    async handleWebhook(message) {
        const handler = this.handlers.get(message.route);
        if (!handler) {
            this.post({ kind: 'webhook-result', id: message.id, status: 404, error: 'no handler for route' });
            return;
        }
        const store = message.config !== undefined || message.dispatchId !== undefined
            ? {
                config: message.config,
                dispatchId: message.dispatchId,
            }
            : undefined;
        const clearDispatch = () => {
            if (store)
                store.dispatchId = undefined;
        };
        const run = async () => {
            try {
                const called = handler({
                    instanceId: message.instanceId,
                    method: message.method,
                    headers: message.headers,
                    query: message.query,
                    body: message.body,
                    rawBody: message.rawBody,
                    verified: message.verified,
                    deliveryId: message.deliveryId,
                    sessionId: message.sessionId,
                });
                const result = (0, worker_hooks_1.isThenable)(called) ? await called : called;
                clearDispatch();
                this.post({
                    kind: 'webhook-result',
                    id: message.id,
                    status: result?.status ?? 200,
                    headers: result?.headers,
                    body: result?.body,
                });
            }
            catch (err) {
                clearDispatch();
                this.post({
                    kind: 'webhook-result',
                    id: message.id,
                    status: 500,
                    error: err instanceof Error ? err.message : String(err),
                });
            }
        };
        if (store) {
            try {
                await worker_hooks_1.hookConfigStore.run(store, run);
            }
            finally {
                clearDispatch();
            }
        }
        else {
            await run();
        }
    }
}
exports.WebhookRegistry = WebhookRegistry;
//# sourceMappingURL=worker-webhooks.js.map