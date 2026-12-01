"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.BaileysLifecycle = exports.BAILEYS_PAIRING_CODE_WINDOW_MS = void 0;
exports.createProxyAgent = createProxyAgent;
exports.createKeyCache = createKeyCache;
const path = __importStar(require("path"));
const fs = __importStar(require("fs"));
const qrcode = __importStar(require("qrcode"));
const https_proxy_agent_1 = require("https-proxy-agent");
const socks_proxy_agent_1 = require("socks-proxy-agent");
const whatsapp_engine_interface_1 = require("../interfaces/whatsapp-engine.interface");
const engine_not_ready_error_1 = require("../../common/errors/engine-not-ready.error");
const proxy_dispatcher_1 = require("../../common/security/proxy-dispatcher");
const baileys_auth_store_1 = require("./baileys-auth-store");
const baileys_logger_1 = require("./baileys-logger");
const baileys_group_metadata_cache_1 = require("./baileys-group-metadata-cache");
const baileys_version_resolver_1 = require("./baileys-version-resolver");
const engine_patch_status_1 = require("./engine-patch-status");
const terminal_engine_failure_1 = require("../terminal-engine-failure");
const baileys_events_1 = require("./baileys-events");
const baileys_message_mapper_1 = require("./baileys-message-mapper");
const baileys_session_store_1 = require("./baileys-session-store");
const baileys_stored_chat_previews_service_1 = require("./baileys-stored-chat-previews.service");
const configuration_1 = require("../../config/configuration");
const wa_id_1 = require("../identity/wa-id");
const recovery_queue_1 = require("../../common/utils/recovery-queue");
const STORED_PREVIEWS_READ_TIMEOUT_MS = 10_000;
const BAILEYS_BROWSER = [
    process.env.BAILEYS_BROWSER_NAME?.trim() || 'Ubuntu',
    'Chrome',
    '120.0.0',
];
const BAILEYS_LOGOUT_ACK_TIMEOUT_MS = 8_000;
const BAILEYS_WS_CONNECTING_DEADLINE_MS = 60_000;
exports.BAILEYS_PAIRING_CODE_WINDOW_MS = 5 * 60_000;
const BAILEYS_QR_REF_MAX_LIFETIME_MS = 60_000;
const QR_REFS_ENDED = 'QR refs attempts ended';
const PAIRING_CODE_NOT_ENTERED = 'Pairing code was not entered in time';
const PROXY_CONNECT_TIMEOUT_MS = 20_000;
const SOCKET_EVENTS = [
    'connection.update',
    'creds.update',
    'messages.upsert',
    'messages.update',
    'message-receipt.update',
    'contacts.upsert',
    'contacts.update',
    'chats.upsert',
    'chats.update',
    'chats.delete',
    'messaging-history.set',
    'lid-mapping.update',
    'group-participants.update',
    'groups.update',
    'groups.upsert',
    'group.join-request',
    'call',
    'presence.update',
];
class AbortableHttpsProxyAgent extends https_proxy_agent_1.HttpsProxyAgent {
    connectTimeoutMs;
    constructor(proxyUrl, connectTimeoutMs) {
        super(proxyUrl);
        this.connectTimeoutMs = connectTimeoutMs;
    }
    async connect(req, opts) {
        const controller = new AbortController();
        const abort = () => controller.abort();
        req.once('abort', abort);
        const timer = setTimeout(abort, this.connectTimeoutMs);
        timer.unref();
        const connectOpts = this.connectOpts;
        this.connectOpts = { ...connectOpts, signal: controller.signal };
        const pending = super.connect(req, opts);
        this.connectOpts = connectOpts;
        try {
            return await pending;
        }
        finally {
            clearTimeout(timer);
            req.off('abort', abort);
        }
    }
}
function createProxyAgent(proxyUrl, connectTimeoutMs = PROXY_CONNECT_TIMEOUT_MS) {
    const { protocol } = new URL(proxyUrl);
    if (protocol === 'http:' || protocol === 'https:') {
        return new AbortableHttpsProxyAgent(proxyUrl, connectTimeoutMs);
    }
    if (protocol === 'socks4:' || protocol === 'socks5:') {
        const agent = new socks_proxy_agent_1.SocksProxyAgent(proxyUrl);
        agent.proxy.host = agent.proxy.host?.replace(/^\[|\]$/g, '');
        return agent;
    }
    throw new Error(`Unsupported proxy protocol for the baileys engine: ${protocol}`);
}
const SIGNAL_KEY_CACHE_TTL_MS = 5 * 60_000;
function createKeyCache(ttlMs = SIGNAL_KEY_CACHE_TTL_MS, now = Date.now) {
    const entries = new Map();
    return {
        get size() {
            return entries.size;
        },
        get(key) {
            const entry = entries.get(key);
            if (!entry)
                return undefined;
            if (entry.expiresAt <= now()) {
                entries.delete(key);
                return undefined;
            }
            return entry.value;
        },
        set(key, value) {
            entries.delete(key);
            const at = now();
            for (const [oldKey, { expiresAt }] of entries) {
                if (expiresAt > at)
                    break;
                entries.delete(oldKey);
            }
            entries.set(key, { value, expiresAt: at + ttlMs });
            return true;
        },
        del: (key) => entries.delete(key),
        flushAll() {
            entries.clear();
        },
    };
}
const newSocketProgress = (loggingIn) => ({
    startedAt: Date.now(),
    loggingIn,
    wsOpened: false,
    linked: false,
    loginConfirmed: false,
    opened: false,
});
class BaileysLifecycle {
    host;
    static RECONNECT_STABILITY_RESET_MS = 5 * 60_000;
    static ADDRESSBOOK_QUIET_MS = 20_000;
    sock = null;
    status = whatsapp_engine_interface_1.EngineStatus.DISCONNECTED;
    qrCode = null;
    qrRenderSequence = 0;
    phoneNumber = null;
    pushName = null;
    teardown = new AbortController();
    get intentionalClose() {
        return this.teardown.signal.aborted;
    }
    versionResolver;
    connecting = false;
    reconnectAttempts = 0;
    reconnectTimer;
    connectingTimer;
    addressbookTimer;
    pairingTimers = [];
    lastConnectionCloseAt = 0;
    socketProgress = newSocketProgress(false);
    storedPreviewsRead = false;
    lib;
    dispatcher;
    proxyAgent;
    remoteLoggedOutHandled = false;
    groupMetadata = new baileys_group_metadata_cache_1.GroupMetadataCache((0, baileys_group_metadata_cache_1.groupMetadataCacheTtlMs)());
    constructor(host) {
        this.host = host;
        this.versionResolver = new baileys_version_resolver_1.BaileysVersionResolver({
            authDir: this.host.config.authDir || path.dirname(this.host.authPath),
            sessionId: this.host.config.sessionId,
            logger: this.host.logger,
        });
    }
    get loadedLib() {
        return this.lib;
    }
    async loadLib() {
        return (this.lib ??= await import('@whiskeysockets/baileys'));
    }
    fetchDispatcher() {
        const { proxyUrl } = this.host.config;
        if (!proxyUrl) {
            return undefined;
        }
        return (this.dispatcher ??= (0, proxy_dispatcher_1.createProxyDispatcher)(proxyUrl));
    }
    closeFetchDispatcher() {
        const dispatcher = this.dispatcher;
        this.dispatcher = undefined;
        void dispatcher?.close().catch(() => undefined);
    }
    detachSocketListeners(sock, keep = []) {
        for (const event of SOCKET_EVENTS) {
            if (keep.includes(event))
                continue;
            try {
                sock?.ev?.removeAllListeners?.(event);
            }
            catch {
            }
        }
    }
    destroyAgent(agent) {
        try {
            agent?.destroy?.();
        }
        catch {
        }
    }
    destroyProxyAgent() {
        const agent = this.proxyAgent;
        this.proxyAgent = undefined;
        this.destroyAgent(agent);
    }
    async initialize() {
        if (this.intentionalClose) {
            return;
        }
        const chatStateStore = this.host.config.chatStateStore;
        if (chatStateStore) {
            await chatStateStore.refreshSession(this.host.config.sessionId).catch(() => undefined);
            if (this.intentionalClose) {
                return;
            }
        }
        const unapplied = (0, engine_patch_status_1.unappliedPatches)('baileys');
        if (unapplied.length) {
            this.host.logger.error((0, engine_patch_status_1.unappliedPatchesMessage)('baileys', unapplied));
        }
        try {
            await this.connect();
        }
        catch (err) {
            this.setStatus(whatsapp_engine_interface_1.EngineStatus.FAILED);
            this.host.getOnError()?.(err instanceof Error ? err.message : String(err));
            throw err;
        }
    }
    async connect() {
        if (this.connecting) {
            return;
        }
        this.connecting = true;
        try {
            await this.connectInner();
        }
        finally {
            this.connecting = false;
        }
    }
    async connectInner() {
        this.setStatus(whatsapp_engine_interface_1.EngineStatus.INITIALIZING);
        let proxyAgent;
        let agentAdopted = false;
        if (this.host.config.proxyUrl) {
            proxyAgent = createProxyAgent(this.host.config.proxyUrl);
            const { protocol, host } = new URL(this.host.config.proxyUrl);
            this.host.logger.log(`Using proxy: ${protocol}//${host}`, { sessionId: this.host.config.sessionId });
            if ((0, proxy_dispatcher_1.hasUnauthenticatableSocks4Credentials)(this.host.config.proxyUrl)) {
                this.host.logger.warn(`Proxy for session ${this.host.config.sessionId} has credentials on a SOCKS4 proxy, which has no ` +
                    `authentication step: the user name is sent as the connect request's user id and the password is ` +
                    `dropped. Use a socks5, http or https proxy, or an IP-authorized one.`);
            }
        }
        try {
            const b = await this.loadLib();
            if (this.intentionalClose) {
                return;
            }
            const { state, saveCreds } = await (0, baileys_auth_store_1.useAtomicMultiFileAuthState)(this.host.authPath, b, this.host.logger);
            if (this.intentionalClose) {
                return;
            }
            if (state.creds.me && !state.creds.account) {
                this.host.logger.warn('Discarding a pairing code that was never entered; the session shows a new QR', {
                    sessionId: this.host.config.sessionId,
                });
                delete state.creds.me;
                delete state.creds.pairingCode;
                await saveCreds().catch(err => this.host.logger.warn('Could not save the credentials after discarding an unfinished pairing', {
                    sessionId: this.host.config.sessionId,
                    error: err instanceof Error ? err.message : String(err),
                }));
                if (this.intentionalClose) {
                    return;
                }
            }
            if (!this.storedPreviewsRead) {
                this.storedPreviewsRead = true;
                const me = state.creds.account ? state.creds.me?.id : undefined;
                if (me) {
                    await this.seedStoredPreviews((0, wa_id_1.userPart)(me));
                    if (this.intentionalClose) {
                        return;
                    }
                }
            }
            const version = await this.versionResolver.resolve(b, {
                dispatcher: this.fetchDispatcher(),
                signal: this.teardown.signal,
            });
            const baileysLogger = (0, baileys_logger_1.createBaileysLogger)();
            state.keys = b.makeCacheableSignalKeyStore(state.keys, baileysLogger, createKeyCache());
            if (this.intentionalClose) {
                return;
            }
            const previous = this.sock;
            this.sock = null;
            if (previous) {
                this.detachSocketListeners(previous);
                try {
                    void previous.end(undefined);
                }
                catch {
                }
            }
            this.destroyProxyAgent();
            this.groupMetadata.clear();
            this.host.clearNumberIdCache?.();
            this.host.dropReadEchoes?.();
            this.cancelPairingWindow();
            this.resetHeldChats();
            const fetchDispatcher = this.fetchDispatcher();
            const sock = b.default({
                auth: state,
                version,
                browser: BAILEYS_BROWSER,
                printQRInTerminal: false,
                agent: proxyAgent,
                fetchAgent: proxyAgent,
                options: (fetchDispatcher ? { dispatcher: fetchDispatcher } : {}),
                shouldSyncHistoryMessage: () => true,
                syncFullHistory: process.env.BAILEYS_SYNC_FULL_HISTORY === 'true',
                markOnlineOnConnect: process.env.BAILEYS_MARK_ONLINE_ON_CONNECT !== 'false',
                getMessage: async (key) => {
                    if (!key.id) {
                        return undefined;
                    }
                    const stored = await this.host.config.messageStore
                        ?.getMessage(this.host.config.dbSessionId, key.id)
                        .catch((error) => {
                        this.host.noteUnreadStoredMessage?.(key);
                        throw error;
                    });
                    if (!stored) {
                        if (this.host.isStoredCopyKept?.(key.id))
                            this.host.noteUnreadStoredMessage?.(key);
                        return undefined;
                    }
                    const bare = (jid) => `${(0, wa_id_1.userPart)(jid)}@${jid.split('@')[1]}`;
                    const asked = key.remoteJid ? bare(key.remoteJid) : undefined;
                    const me = this.sock?.user;
                    const askedByGuest = !!asked &&
                        stored.key.fromMe === true &&
                        (0, wa_id_1.chatKind)(stored.key.remoteJid ?? '') === 'individual' &&
                        [me?.id, me?.lid].some(own => !!own && bare(own) === asked);
                    if (askedByGuest) {
                        return stored.message ?? undefined;
                    }
                    const neutral = (jid) => this.host.toNeutralJid(jid);
                    const chat = (0, baileys_events_1.keyChatIds)(stored.key);
                    if ((0, baileys_events_1.differentWaIds)(chat, [key.remoteJid], neutral)) {
                        return undefined;
                    }
                    const lid = key.remoteJid;
                    if (lid?.endsWith('@lid') && neutral(lid).endsWith('@lid')) {
                        const pn = await this.sock?.signalRepository?.lidMapping?.getPNForLID(lid).catch(() => null);
                        if (pn && (0, baileys_events_1.differentWaIds)(chat, [pn], neutral)) {
                            return undefined;
                        }
                    }
                    return stored.message ?? undefined;
                },
                cachedGroupMetadata: jid => this.groupMetadata.read(jid, () => sock.groupMetadata(jid)),
                logger: baileysLogger,
            });
            const progress = newSocketProgress(Boolean(state.creds.me));
            this.socketProgress = progress;
            try {
                sock.ws.on('CB:success', () => {
                    progress.loginConfirmed = true;
                });
                sock.ws.on('open', () => {
                    progress.wsOpened = true;
                });
                let passkeyAsked = false;
                sock.ws.on('CB:notification,type:passkey_prologue_request', () => {
                    if (this.sock !== sock || this.intentionalClose)
                        return;
                    if (passkeyAsked || progress.opened)
                        return;
                    passkeyAsked = true;
                    this.host.getOnAccountRestriction()?.({ kind: 'passkey_required', code: 'passkey_prologue_request' });
                    this.host.logger.warn('WhatsApp asked for a passkey to finish linking this device. The Baileys engine cannot answer ' +
                        'that request, so the link will not complete; see "Linking asks for a passkey" in the troubleshooting FAQ.', { sessionId: this.host.config.sessionId, action: 'baileys_passkey_required' });
                });
                sock.ws.on('unexpected-response', (_req, res) => {
                    if (this.sock !== sock || this.intentionalClose)
                        return;
                    void sock.end(new Error(`WebSocket upgrade refused (HTTP ${res.statusCode})`));
                });
                let awaitingFirstSync = !((state.creds.accountSyncCounter ?? 0) > 0);
                sock.ev.on('creds.update', update => {
                    void saveCreds().catch(err => {
                        this.host.logger.warn('Baileys creds.update save failed', {
                            sessionId: this.host.config.sessionId,
                            error: err instanceof Error ? err.message : String(err),
                        });
                    });
                    if (awaitingFirstSync && (update.accountSyncCounter ?? 0) > 0) {
                        awaitingFirstSync = false;
                        this.scheduleAddressbookRestore(sock);
                    }
                    const name = update.me?.name;
                    if (name && name !== this.pushName && this.sock === sock && this.status === whatsapp_engine_interface_1.EngineStatus.READY) {
                        this.pushName = name;
                        this.host.getOnPushNameChanged()?.(name);
                    }
                });
                sock.ev.on('connection.update', update => this.handleConnectionUpdate(update, sock));
                sock.ev.on('messages.upsert', event => {
                    this.countHeldFlushMessages(event.messages);
                    this.host.handleMessagesUpsert(event);
                });
                sock.ev.on('messages.update', updates => this.host.handleMessagesUpdate(updates));
                sock.ev.on('message-receipt.update', updates => this.host.handleMessageReceiptUpdate(updates));
                sock.ev.on('contacts.upsert', contacts => {
                    this.host.logContactEvent('contacts.upsert', contacts);
                    this.host.upsertContacts(contacts);
                });
                sock.ev.on('contacts.update', updates => {
                    this.host.logContactEvent('contacts.update', updates);
                    this.host.upsertContacts(updates);
                });
                sock.ev.on('chats.upsert', chats => {
                    this.host.logger.debug('Baileys chats event', {
                        action: 'baileys_chats',
                        event: 'upsert',
                        count: chats?.length ?? 0,
                    });
                    this.upsertMergedChats(chats);
                });
                sock.ev.on('chats.update', updates => {
                    this.host.logger.debug('Baileys chats event', {
                        action: 'baileys_chats',
                        event: 'update',
                        count: updates?.length ?? 0,
                    });
                    for (const update of updates ?? []) {
                        if (Object.hasOwn(update, 'ephemeralExpiration'))
                            this.groupMetadata.invalidate(update.id);
                    }
                    const now = [];
                    for (const update of updates ?? []) {
                        if ((0, baileys_message_mapper_1.mayHoldOnlyNonContent)(update, this.loadedLib))
                            this.hold(update, false);
                        else
                            now.push(update);
                    }
                    this.applyChatUpdates(now, update => (0, baileys_message_mapper_1.withoutNonContentMessage)(update, this.loadedLib));
                });
                sock.ev.on('chats.delete', ids => {
                    this.host.logger.debug('Baileys chats event', {
                        action: 'baileys_chats',
                        event: 'delete',
                        count: ids?.length ?? 0,
                    });
                    this.host.removeChats(ids);
                });
                sock.ev.on('group-participants.update', event => {
                    this.groupMetadata.invalidate(event.id);
                    this.host.handleGroupParticipantsUpdate(event);
                });
                sock.ev.on('groups.update', updates => {
                    this.groupMetadata.applyUpdates(updates);
                    this.host.handleGroupsUpdate(updates);
                });
                sock.ev.on('groups.upsert', groups => {
                    for (const group of groups)
                        this.groupMetadata.invalidate(group.id);
                    this.host.handleGroupsUpsert(groups);
                });
                sock.ev.on('group.join-request', event => this.host.handleGroupJoinRequest(event));
                sock.ev.on('messaging-history.set', history => {
                    if (this.addressbookTimer) {
                        this.scheduleAddressbookRestore(sock);
                    }
                    this.host.upsertContacts((history.contacts ?? []).map(c => ({
                        ...c,
                        notify: c.notify ?? c.name,
                        name: undefined,
                    })));
                    this.upsertMergedChats(history.chats);
                    this.host.addLidMappings(history.lidPnMappings ?? []);
                    void this.host
                        .captureHistoryMessages(history.messages ?? [])
                        .catch(error => this.host.logger.warn('Failed to capture history messages', { error: String(error) }));
                    this.host.logger.debug('History sync received', {
                        action: 'baileys_history_set',
                        sessionId: this.host.config.sessionId,
                        syncType: history.syncType,
                        isLatest: history.isLatest,
                        progress: history.progress,
                        chats: history.chats?.length ?? 0,
                        messages: history.messages?.length ?? 0,
                        contacts: history.contacts?.length ?? 0,
                        namedContacts: history.contacts?.filter(c => c.name || c.notify).length ?? 0,
                        lidContacts: history.contacts?.filter(c => c.lid).length ?? 0,
                        lidPnMappings: history.lidPnMappings?.length ?? 0,
                    });
                });
                sock.ev.on('lid-mapping.update', ({ lid, pn }) => this.host.addLidMappings([{ lid, pn }]));
                sock.ev.on('call', calls => this.host.handleCallEvents(calls));
                sock.ev.on('presence.update', update => this.host.handlePresenceUpdate(update));
            }
            catch (err) {
                this.detachSocketListeners(sock);
                try {
                    void sock.end(undefined);
                }
                catch {
                }
                throw err;
            }
            this.proxyAgent = proxyAgent;
            agentAdopted = true;
            this.sock = sock;
            this.connectingTimer = setTimeout(() => {
                if (this.sock === sock && sock.ws.isConnecting) {
                    void sock.end(new Error(`WebSocket still connecting after ${BAILEYS_WS_CONNECTING_DEADLINE_MS} ms`));
                }
            }, BAILEYS_WS_CONNECTING_DEADLINE_MS);
            this.connectingTimer.unref();
        }
        finally {
            if (!agentAdopted) {
                this.destroyAgent(proxyAgent);
            }
        }
    }
    heldChats = [];
    settleScheduled = false;
    chatFlushEpoch = 0;
    countedInFlush = new Map();
    resetHeldChats() {
        this.chatFlushEpoch++;
        this.heldChats = [];
        this.countedInFlush = new Map();
        this.settleScheduled = false;
    }
    countHeldFlushMessages(messages) {
        const lib = this.loadedLib;
        if (this.heldChats.length === 0 || !lib)
            return;
        for (const message of messages ?? []) {
            const kind = (0, baileys_message_mapper_1.countedMessageKind)(message, lib);
            const chatId = (0, baileys_message_mapper_1.countedChatId)(message.key, lib);
            if (!kind || !chatId)
                continue;
            const counts = this.countedInFlush.get(chatId) ?? { content: 0, noContent: 0 };
            counts[kind]++;
            this.countedInFlush.set(chatId, counts);
        }
    }
    settleHeldChats() {
        const held = this.heldChats;
        const counted = this.countedInFlush;
        this.heldChats = [];
        this.countedInFlush = new Map();
        this.settleScheduled = false;
        const lib = this.loadedLib;
        const noContentOnly = (chat) => {
            const counts = chat.id ? counted.get(chat.id) : undefined;
            return counts && counts.content === 0 ? counts.noContent : 0;
        };
        this.host.upsertChats(held
            .filter(h => h.merged)
            .map(h => {
            const noContent = noContentOnly(h.chat);
            return (0, baileys_message_mapper_1.withoutMergedNonContentMessage)(h.chat, lib, noContent === h.chat.unreadCount ? noContent : 1);
        }));
        this.applyChatUpdates(held.filter(h => !h.merged).map(h => h.chat), update => {
            const noContent = noContentOnly(update);
            return noContent > 0 ? (0, baileys_message_mapper_1.withoutNonContentOnlyFlush)(update, lib, noContent) : update;
        });
    }
    hold(chat, merged) {
        this.heldChats.push({ chat, merged });
        if (this.settleScheduled)
            return;
        this.settleScheduled = true;
        const epoch = this.chatFlushEpoch;
        queueMicrotask(() => {
            if (epoch !== this.chatFlushEpoch || this.intentionalClose)
                return;
            try {
                this.settleHeldChats();
            }
            catch (error) {
                this.host.logger.warn('Could not apply the chats of a flush', { error: String(error) });
            }
        });
    }
    applyChatUpdates(updates, settle) {
        this.host.upsertChats(updates.flatMap(update => {
            const kept = settle(update);
            if (update.id && Object.hasOwn(update, 'unreadCount') && !(kept && Object.hasOwn(kept, 'unreadCount'))) {
                this.host.endReadEcho?.(update.id);
            }
            return kept ?? [];
        }));
    }
    upsertMergedChats(chats) {
        const now = [];
        for (const chat of chats ?? []) {
            if ((0, baileys_message_mapper_1.mayCountSeveralNonContent)(chat, this.loadedLib))
                this.hold(chat, true);
            else
                now.push((0, baileys_message_mapper_1.withoutMergedNonContentMessage)(chat, this.loadedLib));
        }
        this.host.upsertChats(now);
    }
    scheduleAddressbookRestore(sock) {
        this.cancelAddressbookRestore();
        this.addressbookTimer = setTimeout(() => {
            this.addressbookTimer = undefined;
            if (this.sock !== sock) {
                return;
            }
            this.host.restoreAddressbookSnapshot().catch(err => {
                this.host.logger.warn('Address-book restore after the initial sync failed', {
                    sessionId: this.host.config.sessionId,
                    error: err instanceof Error ? err.message : String(err),
                });
            });
        }, BaileysLifecycle.ADDRESSBOOK_QUIET_MS);
        this.addressbookTimer.unref();
    }
    cancelAddressbookRestore() {
        clearTimeout(this.addressbookTimer);
        this.addressbookTimer = undefined;
    }
    armPairingWindow(sock) {
        this.cancelPairingWindow();
        const waiting = () => this.sock === sock && this.status === whatsapp_engine_interface_1.EngineStatus.QR_READY;
        const dropQr = setTimeout(() => {
            if (waiting())
                this.qrCode = null;
        }, BAILEYS_QR_REF_MAX_LIFETIME_MS);
        const end = setTimeout(() => {
            if (!waiting())
                return;
            this.host.logger.log('Pairing code was not entered in time; starting a new registration', {
                sessionId: this.host.config.sessionId,
                action: 'baileys_pairing_code_expired',
            });
            void sock.end(new Error(PAIRING_CODE_NOT_ENTERED));
        }, exports.BAILEYS_PAIRING_CODE_WINDOW_MS);
        dropQr.unref();
        end.unref();
        this.pairingTimers = [dropQr, end];
    }
    cancelPairingWindow() {
        for (const timer of this.pairingTimers)
            clearTimeout(timer);
        this.pairingTimers = [];
    }
    handleConnectionUpdate(update, sock = this.sock) {
        if (!sock || this.sock !== sock)
            return;
        if (this.intentionalClose) {
            if (update.connection === 'close') {
                clearTimeout(this.connectingTimer);
                this.cancelAddressbookRestore();
                this.cancelPairingWindow();
                this.setStatus(whatsapp_engine_interface_1.EngineStatus.DISCONNECTED);
            }
            return;
        }
        const { connection, qr, isNewLogin, lastDisconnect, reachoutTimeLock } = update;
        if (reachoutTimeLock) {
            this.reportReachoutTimelock(reachoutTimeLock);
        }
        if (qr && this.status !== whatsapp_engine_interface_1.EngineStatus.AUTHENTICATING) {
            void this.handleQrCode(qr);
        }
        if (isNewLogin) {
            this.qrCode = null;
            this.reconnectAttempts = 0;
            this.cancelPairingWindow();
            this.socketProgress.linked = true;
            this.setStatus(whatsapp_engine_interface_1.EngineStatus.AUTHENTICATING);
        }
        if (connection === 'connecting') {
            this.setStatus(whatsapp_engine_interface_1.EngineStatus.INITIALIZING);
        }
        if (connection === 'open') {
            this.socketProgress.opened = true;
            clearTimeout(this.connectingTimer);
            this.cancelPairingWindow();
            this.qrCode = null;
            this.phoneNumber = this.host.extractPhone(this.sock?.user?.id);
            this.pushName = this.sock?.authState?.creds?.me?.name ?? null;
            const me = this.sock?.user;
            if (me?.id && me.lid) {
                this.host.addLidMappings([{ lid: `${(0, wa_id_1.userPart)(me.lid)}@lid`, pn: `${(0, wa_id_1.userPart)(me.id)}@s.whatsapp.net` }]);
            }
            this.setStatus(whatsapp_engine_interface_1.EngineStatus.READY);
            this.host.getOnReady()?.(this.phoneNumber ?? '', this.pushName ?? '');
            void this.probeAccountRestriction();
            void this.host.hydrateNames();
        }
        if (connection === 'close') {
            clearTimeout(this.connectingTimer);
            this.cancelAddressbookRestore();
            this.cancelPairingWindow();
            const statusCode = lastDisconnect?.error?.output
                ?.statusCode;
            if (this.intentionalClose) {
                this.setStatus(whatsapp_engine_interface_1.EngineStatus.DISCONNECTED);
                return;
            }
            if (statusCode === this.lib?.DisconnectReason.loggedOut) {
                void this.handleRemoteLoggedOut();
                return;
            }
            if (statusCode === (this.lib?.DisconnectReason.connectionReplaced ?? 440)) {
                this.teardownTerminalClose();
                this.host.getOnError()?.(`${terminal_engine_failure_1.CONNECTION_REPLACED_REASON} — stop the other instance, then start this session again`);
                return;
            }
            if (statusCode === (this.lib?.DisconnectReason.forbidden ?? 403)) {
                this.teardownTerminalClose();
                this.host.getOnError()?.(`${terminal_engine_failure_1.ACCOUNT_REJECTED_REASON} — the number is likely banned or blocked; reconnecting will not help`);
                return;
            }
            const stage = this.closeStage();
            const closed = { stage, statusCode, aliveMs: Date.now() - this.socketProgress.startedAt };
            const linkRestart = stage === 'linked' && statusCode === (this.lib?.DisconnectReason.restartRequired ?? 515);
            this.host.logger.log(linkRestart
                ? 'Baileys link accepted; restarting the connection as WhatsApp asked'
                : 'Baileys connection dropped; reconnecting', {
                sessionId: this.host.config.sessionId,
                statusCode,
                reason: lastDisconnect?.error?.message,
                stage,
                aliveMs: closed.aliveMs,
                action: linkRestart ? 'baileys_link_restart' : 'baileys_connection_dropped',
            });
            const closeMessage = lastDisconnect?.error?.message;
            const qrWindowEnded = closeMessage === QR_REFS_ENDED || closeMessage === PAIRING_CODE_NOT_ENTERED;
            this.setStatus(whatsapp_engine_interface_1.EngineStatus.INITIALIZING);
            if (this.reconnectTimer) {
                return;
            }
            const now = Date.now();
            if (qrWindowEnded || now - this.lastConnectionCloseAt > BaileysLifecycle.RECONNECT_STABILITY_RESET_MS) {
                this.reconnectAttempts = 0;
            }
            this.lastConnectionCloseAt = now;
            this.scheduleReconnect(!qrWindowEnded, closed);
        }
    }
    closeStage() {
        const { loggingIn, wsOpened, linked, loginConfirmed, opened } = this.socketProgress;
        if (opened)
            return 'open';
        if (linked)
            return 'linked';
        if (!wsOpened && !loginConfirmed)
            return 'connecting';
        if (!loggingIn)
            return 'registration';
        return loginConfirmed ? 'login_confirmed' : 'login_unconfirmed';
    }
    reportReachoutTimelock(state) {
        const report = this.host.getOnAccountRestriction();
        if (!report)
            return;
        if (!state.isActive) {
            report(null);
            return;
        }
        const endsAt = state.timeEnforcementEnds?.getTime();
        report({
            kind: 'reachout_timelock',
            code: state.enforcementType ?? 'DEFAULT',
            expiresAt: typeof endsAt === 'number' && Number.isFinite(endsAt) ? endsAt : undefined,
        });
    }
    async probeAccountRestriction() {
        try {
            await this.sock?.fetchAccountReachoutTimelock();
        }
        catch (error) {
            this.host.logger.debug('Could not read the account restriction state', {
                action: 'baileys_restriction_probe_failed',
                sessionId: this.host.config.sessionId,
                error: String(error),
            });
        }
    }
    scheduleReconnect(countAttempt = true, closed) {
        if (this.intentionalClose || this.reconnectTimer) {
            return;
        }
        if (countAttempt) {
            this.reconnectAttempts += 1;
        }
        const step = Math.max(this.reconnectAttempts - 1, 0);
        const delay = Math.min(60_000, 1_000 * 2 ** step) + Math.floor(Math.random() * 1000);
        if (countAttempt) {
            this.host.getOnReconnecting()?.(this.reconnectAttempts, delay, closed);
        }
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = undefined;
            if (this.intentionalClose) {
                return;
            }
            void this.connect().catch(err => {
                this.host.logger.warn('Baileys reconnect attempt failed; will retry', {
                    attempt: this.reconnectAttempts,
                    error: err instanceof Error ? err.message : String(err),
                });
                this.scheduleReconnect();
            });
        }, delay);
    }
    async handleQrCode(qr) {
        const sock = this.sock;
        const sequence = ++this.qrRenderSequence;
        this.qrCode = null;
        try {
            const rendered = await qrcode.toDataURL(qr);
            if (sequence !== this.qrRenderSequence ||
                this.intentionalClose ||
                this.sock !== sock ||
                !sock?.ws.isOpen ||
                this.status === whatsapp_engine_interface_1.EngineStatus.AUTHENTICATING ||
                this.status === whatsapp_engine_interface_1.EngineStatus.READY ||
                this.status === whatsapp_engine_interface_1.EngineStatus.FAILED ||
                this.status === whatsapp_engine_interface_1.EngineStatus.DISCONNECTED ||
                sock.user?.id) {
                return;
            }
            this.qrCode = rendered;
            this.setStatus(whatsapp_engine_interface_1.EngineStatus.QR_READY);
            this.host.getOnQRCode()?.(this.qrCode);
        }
        catch (error) {
            this.host.logger.error('Error generating QR code', String(error));
        }
    }
    dropConnectionState() {
        this.host.liveCalls.clear();
        this.groupMetadata.clear();
        this.host.clearNumberIdCache?.();
        this.resetHeldChats();
    }
    disconnect() {
        this.teardown.abort();
        this.host.fenceStoredWrites?.();
        this.host.inboundLimiter?.close();
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = undefined;
        }
        clearTimeout(this.connectingTimer);
        this.cancelAddressbookRestore();
        this.cancelPairingWindow();
        const sock = this.sock;
        this.sock = null;
        this.detachSocketListeners(sock);
        void sock?.end(undefined);
        this.destroyProxyAgent();
        this.closeFetchDispatcher();
        this.dropConnectionState();
        this.setStatus(whatsapp_engine_interface_1.EngineStatus.DISCONNECTED);
        return Promise.resolve();
    }
    async logout(options = {}) {
        this.teardown.abort();
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = undefined;
        }
        const sourceSock = this.sock;
        if (!sourceSock) {
            this.closeFetchDispatcher();
            throw new Error('No live WhatsApp socket — the unlink was not sent');
        }
        if (options.refusedLink) {
            this.detachSocketListeners(sourceSock, ['connection.update', 'creds.update']);
            this.host.fenceStoredWrites();
            this.setStatus(whatsapp_engine_interface_1.EngineStatus.DISCONNECTED);
        }
        try {
            const b = await this.loadLib();
            const jid = sourceSock.authState?.creds?.me?.id;
            if (!jid || !sourceSock.authState?.creds?.account) {
                if (!(await this.keepsQuarantinedCredentials())) {
                    throw new engine_not_ready_error_1.EngineNotReadyError('This session has no linked WhatsApp device, so there is nothing to unlink. It was stopped; start it to link a device, or delete it.');
                }
                throw new Error('No linked companion identity — the unlink was not sent');
            }
            const response = await sourceSock.query({
                tag: 'iq',
                attrs: { to: b.S_WHATSAPP_NET, type: 'set', id: sourceSock.generateMessageTag(), xmlns: 'md' },
                content: [{ tag: 'remove-companion-device', attrs: { jid, reason: 'user_initiated' } }],
            }, BAILEYS_LOGOUT_ACK_TIMEOUT_MS);
            if (!response) {
                throw new Error('WhatsApp did not acknowledge the unlink request');
            }
            this.localSocketShutdown(sourceSock);
            this.host.fenceStoredWrites();
            if (!options.refusedLink)
                await this.clearStoredAccountState();
            await this.clearAuthState();
        }
        catch (err) {
            this.localSocketShutdown(sourceSock);
            if (options.refusedLink) {
                await this.clearAuthState().catch((removal) => this.host.logger.warn('Failed to remove the credentials of a refused link', {
                    error: removal instanceof Error ? removal.message : String(removal),
                }));
            }
            throw err;
        }
    }
    async keepsQuarantinedCredentials() {
        try {
            return (await fs.promises.readdir(this.host.authPath)).some(entry => entry.startsWith('corrupt-'));
        }
        catch (err) {
            return err?.code !== 'ENOENT';
        }
    }
    localSocketShutdown(sourceSock) {
        this.host.inboundLimiter?.close();
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = undefined;
        }
        clearTimeout(this.connectingTimer);
        this.cancelAddressbookRestore();
        this.cancelPairingWindow();
        this.detachSocketListeners(sourceSock);
        try {
            void sourceSock.end(undefined);
        }
        catch {
        }
        this.destroyProxyAgent();
        this.closeFetchDispatcher();
        this.dropConnectionState();
        if (this.sock === sourceSock) {
            this.sock = null;
        }
        this.setStatus(whatsapp_engine_interface_1.EngineStatus.DISCONNECTED);
    }
    teardownTerminalClose() {
        this.host.fenceStoredWrites?.();
        this.host.inboundLimiter?.close();
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = undefined;
        }
        const dead = this.sock;
        this.sock = null;
        this.detachSocketListeners(dead);
        try {
            void dead?.end(undefined);
        }
        catch {
        }
        this.destroyProxyAgent();
        this.closeFetchDispatcher();
        this.dropConnectionState();
        this.setStatus(whatsapp_engine_interface_1.EngineStatus.FAILED);
    }
    async handleRemoteLoggedOut() {
        if (this.remoteLoggedOutHandled)
            return;
        this.remoteLoggedOutHandled = true;
        this.teardown.abort();
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = undefined;
        }
        clearTimeout(this.connectingTimer);
        this.cancelAddressbookRestore();
        this.cancelPairingWindow();
        this.setStatus(whatsapp_engine_interface_1.EngineStatus.DISCONNECTED);
        const dead = this.sock;
        this.sock = null;
        this.dropConnectionState();
        this.host.fenceStoredWrites();
        this.host.inboundLimiter?.close();
        this.detachSocketListeners(dead);
        try {
            void dead?.end(undefined);
        }
        catch {
        }
        this.destroyProxyAgent();
        this.closeFetchDispatcher();
        const cleanup = (async () => {
            try {
                await this.clearStoredAccountState();
                await this.clearAuthState();
            }
            catch (err) {
                this.setStatus(whatsapp_engine_interface_1.EngineStatus.FAILED);
                this.host.getOnError()?.(`${terminal_engine_failure_1.LOGOUT_CLEANUP_FAILED_REASON}: ${err instanceof Error ? err.message : String(err)}`);
                return;
            }
            this.host.getOnDisconnected()?.('logged out');
        })();
        this.host.getOnCredentialTeardownStarted()?.(cleanup);
        await cleanup;
    }
    async seedStoredPreviews(phone) {
        const source = this.host.config.storedChatPreviews;
        if (!source)
            return;
        const limit = (0, configuration_1.resolveNonNegativeIntEnv)(process.env.BAILEYS_SESSION_STORE_MAX_ENTRIES, baileys_session_store_1.SESSION_STORE_MAP_CAP_DEFAULT);
        let giveUp;
        try {
            const rows = await Promise.race([
                source.latestPerChat(this.host.config.dbSessionId, (0, baileys_stored_chat_previews_service_1.ownAccountIds)(phone), limit),
                new Promise((_, reject) => {
                    giveUp = setTimeout(() => reject(new Error(`no answer within ${STORED_PREVIEWS_READ_TIMEOUT_MS} ms`)), STORED_PREVIEWS_READ_TIMEOUT_MS);
                }),
            ]);
            this.host.seedStoredPreviews(rows);
        }
        catch (err) {
            this.host.logger.warn('Could not read the stored chats; the chat list fills as messages arrive', {
                sessionId: this.host.config.sessionId,
                error: err instanceof Error ? err.message : String(err),
            });
        }
        finally {
            clearTimeout(giveUp);
        }
    }
    async clearStoredAccountState() {
        this.host.onStoredAccountCleared?.();
        const refused = await this.wipeStoredAccountState().catch((err) => err);
        if (!refused || !(0, recovery_queue_1.isDatabaseUnavailable)(refused))
            return;
        const before = new Date();
        this.host.config.messageStore?.hideUpTo?.(this.host.config.dbSessionId, before);
        this.host.config.chatStateStore?.hideUpTo?.(this.host.config.sessionId, before);
        this.host.onStoredAccountWipeRefused?.(before);
    }
    async wipeStoredAccountState() {
        const { messageStore, chatStateStore, dbSessionId, sessionId } = this.host.config;
        let failure;
        const warn = (what) => (err) => {
            failure ??= err;
            this.host.logger.warn(`Failed to clear the stored ${what} of an unlinked account`, {
                sessionId,
                error: err instanceof Error ? err.message : String(err),
            });
        };
        const cleared = (what) => () => this.host.logger.log(`Cleared the stored ${what} of an unlinked account`, { sessionId });
        await messageStore?.clearSession(dbSessionId).then(cleared('messages'), warn('messages'));
        await chatStateStore?.clearSession(sessionId).then(cleared('chat states'), warn('chat states'));
        if (failure !== undefined)
            throw failure instanceof Error ? failure : new Error('The stores could not be cleared');
    }
    async clearAuthState() {
        try {
            await fs.promises.rm(this.host.authPath, { recursive: true, force: true });
            this.host.logger.log('Cleared Baileys auth state', { authPath: this.host.authPath });
        }
        catch (err) {
            this.host.logger.warn('Failed to clear Baileys auth state', {
                error: err instanceof Error ? err.message : String(err),
            });
            throw err;
        }
    }
    destroy() {
        this.teardown.abort();
        this.host.fenceStoredWrites?.();
        this.host.inboundLimiter?.close();
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = undefined;
        }
        clearTimeout(this.connectingTimer);
        this.cancelAddressbookRestore();
        this.cancelPairingWindow();
        const sock = this.sock;
        this.sock = null;
        this.detachSocketListeners(sock);
        void sock?.end(undefined);
        this.destroyProxyAgent();
        this.closeFetchDispatcher();
        this.dropConnectionState();
        this.setStatus(whatsapp_engine_interface_1.EngineStatus.DISCONNECTED);
        return Promise.resolve();
    }
    forceDestroy() {
        return this.destroy();
    }
    getStatus() {
        return this.status;
    }
    async probeLiveness() {
        return this.status === whatsapp_engine_interface_1.EngineStatus.READY && this.sock != null;
    }
    getQRCode() {
        return this.qrCode;
    }
    async requestPairingCode(phoneNumber) {
        if (!this.sock?.ws.isOpen || this.status !== whatsapp_engine_interface_1.EngineStatus.QR_READY) {
            throw new engine_not_ready_error_1.EngineNotReadyError('Session is not waiting to be linked. Start it and wait for the QR stage.');
        }
        const sock = this.sock;
        const stopped = () => this.sock !== sock || this.getStatus() !== whatsapp_engine_interface_1.EngineStatus.QR_READY;
        const notWaiting = () => new engine_not_ready_error_1.EngineNotReadyError('Session stopped waiting to be linked while the pairing code was requested.');
        let code;
        try {
            code = await sock.requestPairingCode(phoneNumber);
        }
        catch (error) {
            if (stopped())
                throw notWaiting();
            throw error;
        }
        if (stopped())
            throw notWaiting();
        this.armPairingWindow(sock);
        return code;
    }
    getPhoneNumber() {
        return this.phoneNumber;
    }
    getPushName() {
        return this.pushName;
    }
    ensureReady() {
        if (this.status !== whatsapp_engine_interface_1.EngineStatus.READY || !this.sock) {
            throw new engine_not_ready_error_1.EngineNotReadyError();
        }
    }
    setStatus(status) {
        if (this.status === status) {
            return;
        }
        if (status !== whatsapp_engine_interface_1.EngineStatus.QR_READY) {
            this.qrCode = null;
        }
        this.status = status;
        this.host.getOnStateChanged()?.(status);
    }
}
exports.BaileysLifecycle = BaileysLifecycle;
//# sourceMappingURL=baileys-lifecycle.js.map