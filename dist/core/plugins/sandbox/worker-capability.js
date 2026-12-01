"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WorkerCapabilityClient = void 0;
exports.buildSandboxContext = buildSandboxContext;
const protocol_1 = require("./protocol");
const worker_hooks_1 = require("./worker-hooks");
class WorkerCapabilityClient {
    post;
    nextId = 1;
    pending = new Map();
    held = [];
    constructor(post) {
        this.post = post;
    }
    call(verb, args) {
        return new Promise((resolve, reject) => {
            const store = worker_hooks_1.hookConfigStore.getStore();
            const originScope = worker_hooks_1.hookOriginStore.getStore();
            const call = {
                verb,
                args,
                store,
                originScope,
                inFlight: store?.inFlight,
                dispatchId: store?.dispatchId,
                waiter: { resolve, reject },
            };
            if (this.pending.size < protocol_1.SANDBOX_MAX_PENDING_CAPS) {
                this.send(call);
                return;
            }
            if (this.held.length >= protocol_1.SANDBOX_MAX_HELD_CAPS) {
                reject(new Error(`capability call rejected: too many held capability calls (limit ${protocol_1.SANDBOX_MAX_HELD_CAPS})`));
                return;
            }
            try {
                call.args = structuredClone(args);
                this.held.push(call);
            }
            catch (error) {
                reject(error instanceof Error ? error : new Error(String(error)));
            }
        });
    }
    handleResult(message) {
        const waiter = this.pending.get(message.id);
        if (!waiter)
            return;
        this.pending.delete(message.id);
        if (message.ok)
            waiter.resolve(message.result);
        else
            waiter.reject(new Error(message.error));
        while (this.held.length > 0 && this.pending.size < protocol_1.SANDBOX_MAX_PENDING_CAPS)
            this.send(this.held.shift());
    }
    send({ verb, args, store, originScope, inFlight, dispatchId: originDispatchId, waiter }) {
        const chain = store?.inFlight;
        const dispatchId = store?.dispatchId;
        const netScopeId = store?.netScopeId;
        const originHook = originScope?.event;
        if (inFlight && !chain && protocol_1.SEND_CAP_VERBS.has(verb)) {
            waiter.reject(new Error(`capability call rejected: too many unanswered capability calls (limit ${protocol_1.SANDBOX_MAX_PENDING_CAPS}) ` +
                `before the hook handler that made this ${verb} call returned`));
            return;
        }
        if (originDispatchId && !dispatchId && !netScopeId && verb === 'net.fetch') {
            waiter.reject(new Error(`capability call rejected: too many unanswered capability calls (limit ${protocol_1.SANDBOX_MAX_PENDING_CAPS}) ` +
                `before the dispatch that made this ${verb} call returned`));
            return;
        }
        const id = this.nextId++;
        try {
            const message = { kind: 'cap', id, verb, args };
            if (chain)
                message.inFlight = chain;
            if (dispatchId)
                message.dispatchId = dispatchId;
            else if (netScopeId && verb === 'net.fetch')
                message.netScopeId = netScopeId;
            if (originHook)
                message.originHook = originHook;
            this.post(message);
            this.pending.set(id, waiter);
        }
        catch (error) {
            waiter.reject(error);
        }
    }
}
exports.WorkerCapabilityClient = WorkerCapabilityClient;
function buildSandboxContext(client) {
    return {
        messages: {
            sendText: (sessionId, chatId, text) => client.call('messages.sendText', [sessionId, chatId, text]),
            reply: (sessionId, chatId, quotedMessageId, text) => client.call('messages.reply', [sessionId, chatId, quotedMessageId, text]),
        },
        engine: {
            getGroupInfo: (sessionId, groupId) => client.call('engine.getGroupInfo', [sessionId, groupId]),
            getContacts: sessionId => client.call('engine.getContacts', [sessionId]),
            getContactById: (sessionId, contactId) => client.call('engine.getContactById', [sessionId, contactId]),
            checkNumberExists: (sessionId, phone) => client.call('engine.checkNumberExists', [sessionId, phone]),
            getChats: sessionId => client.call('engine.getChats', [sessionId]),
            getChatHistory: (sessionId, chatId, limit, includeMedia) => client.call('engine.getChatHistory', [sessionId, chatId, limit, includeMedia]),
            canonicalChatId: (sessionId, chatId) => client.call('engine.canonicalChatId', [sessionId, chatId]),
        },
        storage: {
            get: key => client.call('storage.get', [key]),
            set: (key, value) => client.call('storage.set', [key, value]),
            delete: key => client.call('storage.delete', [key]),
            list: prefix => client.call('storage.list', [prefix]),
        },
        net: {
            fetch: (url, init) => client.call('net.fetch', [url, init]),
        },
        conversations: {
            send: env => client.call('conversation.send', [env]),
        },
        handover: {
            set: (key, state) => client.call('handover.set', [key, state]),
        },
        mappings: {
            upsert: (key, providerConversationId) => client.call('mappings.upsert', [key, providerConversationId]),
            get: key => client.call('mappings.get', [key]),
            getByProvider: (instanceId, providerConversationId) => client.call('mappings.getByProvider', [instanceId, providerConversationId]),
        },
    };
}
//# sourceMappingURL=worker-capability.js.map