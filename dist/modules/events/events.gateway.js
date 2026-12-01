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
var EventsGateway_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.EventsGateway = exports.CHAT_IDS_MEMO_MAX = exports.CHAT_IDS_MEMO_TTL_MS = exports.WS_MAX_FRAME_BYTES = exports.QR_DENIED_ROOM = void 0;
exports.isSessionSubscriptionAllowed = isSessionSubscriptionAllowed;
const websockets_1 = require("@nestjs/websockets");
const socket_io_1 = require("socket.io");
const common_1 = require("@nestjs/common");
const typeorm_1 = require("@nestjs/typeorm");
const typeorm_2 = require("typeorm");
const crypto_1 = require("crypto");
const os_1 = require("os");
const logger_service_1 = require("../../common/services/logger.service");
const request_context_1 = require("../../common/services/request-context");
const config_1 = require("@nestjs/config");
const auth_service_1 = require("../auth/auth.service");
const browser_session_service_1 = require("../auth/browser-session.service");
const browser_session_entity_1 = require("../auth/entities/browser-session.entity");
const auth_failure_audit_limiter_1 = require("../audit/auth-failure-audit-limiter");
const browser_session_util_1 = require("../auth/browser-session.util");
const chat_scope_service_1 = require("../auth/chat-scope.service");
const redis_io_adapter_1 = require("./redis-io.adapter");
const ws_restricted_presence_1 = require("./ws-restricted-presence");
const lid_mapping_store_service_1 = require("../../engine/identity/lid-mapping-store.service");
const wa_id_1 = require("../../engine/identity/wa-id");
const audit_service_1 = require("../audit/audit.service");
const audit_log_entity_1 = require("../audit/entities/audit-log.entity");
const bootstrap_security_1 = require("../../config/bootstrap-security");
const ip_1 = require("../../common/utils/ip");
const inline_media_1 = require("../../common/utils/inline-media");
const path_safety_1 = require("../../common/utils/path-safety");
const api_key_entity_1 = require("../auth/entities/api-key.entity");
const api_key_authorization_1 = require("../auth/api-key-authorization");
const api_key_permissions_1 = require("../auth/api-key-permissions");
const ws_rate_limit_1 = require("./ws-rate-limit");
function resolveWsCorsConfig() {
    const policy = (0, bootstrap_security_1.resolveCorsPolicy)(process.env.CORS_ORIGINS, process.env.NODE_ENV);
    return {
        origin: policy.allowAnyOrigin ? true : policy.origins,
        credentials: policy.credentials,
    };
}
function readTrustedProxies() {
    return (0, ip_1.parseTrustedProxies)(process.env.TRUSTED_PROXIES);
}
const ws_messages_dto_1 = require("./dto/ws-messages.dto");
const wildcard_events_1 = require("../../common/utils/wildcard-events");
const CHAT_EVENTS = new Set([
    'message.received',
    'message.sent',
    'message.ack',
    'message.receipt',
    'message.revoked',
    'message.reaction',
    'message.edited',
    'group.join',
    'group.leave',
    'group.update',
    'presence.update',
    'event.response',
    'poll.vote',
]);
function withSafeRequestId(message) {
    if (typeof message !== 'object' || message === null || Array.isArray(message))
        return message;
    const { requestId } = message;
    if (requestId === undefined)
        return message;
    if (typeof requestId === 'string' && requestId.length <= MAX_REQUEST_ID_LENGTH)
        return message;
    return { ...message, requestId: undefined };
}
function chatRoom(sessionId, event, chatId) {
    return `${(0, ws_messages_dto_1.buildRoomName)(sessionId, event)}:chat:${encodeURIComponent(chatId)}`;
}
function isSessionSubscriptionAllowed(allowedSessions, sessionId) {
    if (!allowedSessions || allowedSessions.length === 0) {
        return true;
    }
    if (sessionId === '*') {
        return false;
    }
    return allowedSessions.includes(sessionId);
}
exports.QR_DENIED_ROOM = 'role:qr-denied';
const QR_ALLOWED_ROLES = new Set([api_key_entity_1.ApiKeyRole.OPERATOR, api_key_entity_1.ApiKeyRole.ADMIN]);
const MAX_SUBSCRIBE_SESSION_ID_LENGTH = 128;
const MAX_REQUEST_ID_LENGTH = 128;
const MAX_ROOMS_PER_SOCKET = 4096;
const TOO_MANY_SUBSCRIPTIONS_MESSAGE = `A connection may hold at most ${MAX_ROOMS_PER_SOCKET} subscriptions; unsubscribe first`;
function isSessionSelector(sessionId) {
    return sessionId === '*' || (sessionId.length <= MAX_SUBSCRIBE_SESSION_ID_LENGTH && (0, path_safety_1.isSafeSessionName)(sessionId));
}
function isKeyRefusal(error) {
    return error instanceof common_1.UnauthorizedException || error instanceof common_1.ForbiddenException;
}
const KEY_UNREADABLE_MESSAGE = 'The API key could not be checked; retry shortly';
const EVICTION_MESSAGES = {
    revoked: 'API key has been revoked',
    deleted: 'API key has been deleted',
    authorization_changed: 'API key authorization changed; please reconnect',
    expired: 'API key has expired',
};
const BROWSER_SESSION_EVICTION_MESSAGES = {
    logged_out: 'Session has been logged out',
    revoked: 'Session has been revoked',
    expired: 'Session has expired',
};
exports.WS_MAX_FRAME_BYTES = 8 * 1024;
exports.CHAT_IDS_MEMO_TTL_MS = 5_000;
exports.CHAT_IDS_MEMO_MAX = 1_000;
const MAX_CHAT_DELIVERIES_PER_CHAT = 64;
const MAX_CHAT_DELIVERIES_PER_SESSION = 1_024;
const CHAT_DELIVERY_DROP_WARN_INTERVAL_MS = 60_000;
const CHAT_DELIVERY_DROP_WARN_MAX = 1_000;
let EventsGateway = class EventsGateway {
    static { EventsGateway_1 = this; }
    authService;
    auditService;
    configService;
    chatScope;
    browserSessionService;
    lidMappingStore;
    restrictedPresence;
    mainDataSource;
    server;
    logger = (0, logger_service_1.createLogger)('EventsGateway');
    socketsByKeyId = new Map();
    socketsByBrowserSessionId = new Map();
    chatDeliveries = new Map();
    chatDeliveryActive = new Set();
    chatDeliveryDropWarn = new Map();
    destroyed = false;
    chatIdsMemo = new Map();
    pendingSubscriptions = new WeakMap();
    authzSweepTimer;
    unsubscribeMappingLearned;
    rateLimits;
    frameLimiter;
    handshakeLimiter;
    violations = new Map();
    static VIOLATION_AUDIT_WINDOW_MS = 60_000;
    static MAX_VIOLATION_KEYS = 10_000;
    constructor(authService, auditService, configService, chatScope = new chat_scope_service_1.ChatScopeService(), browserSessionService, lidMappingStore, restrictedPresence, mainDataSource) {
        this.authService = authService;
        this.auditService = auditService;
        this.configService = configService;
        this.chatScope = chatScope;
        this.browserSessionService = browserSessionService;
        this.lidMappingStore = lidMappingStore;
        this.restrictedPresence = restrictedPresence;
        this.mainDataSource = mainDataSource;
        this.rateLimits = (0, ws_rate_limit_1.readWsRateLimitConfig)();
        this.frameLimiter = new ws_rate_limit_1.TokenBucketLimiter(this.rateLimits.framePerSecond, this.rateLimits.frameBurst);
        this.handshakeLimiter = new ws_rate_limit_1.SlidingWindowLimiter(this.rateLimits.handshakeMax, this.rateLimits.handshakeWindowMs);
        const onLearned = ({ lid, phone }) => {
            const lidUser = (0, wa_id_1.userPart)(lid.trim());
            const phoneUser = (0, wa_id_1.userPart)(phone.trim());
            if (lidUser)
                this.invalidateChatIdsMemo(`${lidUser}@lid`);
            if (phoneUser)
                this.invalidateChatIdsMemo(`${phoneUser}@c.us`);
        };
        this.unsubscribeMappingLearned =
            this.lidMappingStore?.onMappingLearned?.(onLearned) ?? this.chatScope.onMappingLearned?.(onLearned);
        this.restrictedPresence?.bindLocalCheck(() => this.hasLocalRestrictedSocket());
    }
    afterInit() {
        this.logger.log('WebSocket Gateway initialized');
        this.authzSweepTimer = setInterval(() => {
            void this.sweepApiKeyAuthorization().catch(error => this.logger.error('Failed to sweep WebSocket API key authorization', error instanceof Error ? error.stack : error));
        }, 60_000);
        this.authzSweepTimer.unref?.();
        if (!this.restrictedPresence && (0, redis_io_adapter_1.isWsRedisEnabled)()) {
            const nodeId = this.configService.get('session.nodeId') || process.env.NODE_ID || (0, os_1.hostname)();
            this.restrictedPresence = ws_restricted_presence_1.WsRestrictedPresenceTracker.createDefault(nodeId, () => this.hasLocalRestrictedSocket());
        }
        this.restrictedPresence?.start();
    }
    async onModuleDestroy() {
        this.destroyed = true;
        if (this.authzSweepTimer)
            clearInterval(this.authzSweepTimer);
        this.authzSweepTimer = undefined;
        this.unsubscribeMappingLearned?.();
        this.unsubscribeMappingLearned = undefined;
        this.chatDeliveries.clear();
        this.chatDeliveryActive.clear();
        this.chatDeliveryDropWarn.clear();
        await this.restrictedPresence?.destroy();
    }
    async sweepApiKeyAuthorization(now = Date.now()) {
        for (const [keyId, sockets] of Array.from(this.socketsByKeyId.entries())) {
            if (Array.from(sockets).some(client => this.isSnapshotExpired(client, now))) {
                this.evictApiKey(keyId, 'expired');
            }
        }
        const keyIds = Array.from(this.socketsByKeyId.keys());
        if (keyIds.length > 0) {
            try {
                const current = await this.authService.findAuthorizationStates(keyIds);
                const byId = new Map(current.map(key => [key.id, key]));
                for (const keyId of keyIds) {
                    const reason = this.evictionReason(byId.get(keyId), this.socketsByKeyId.get(keyId), now);
                    if (reason)
                        this.evictApiKey(keyId, reason);
                }
            }
            catch (error) {
                this.logger.error('Failed to sweep WebSocket API key authorization', error instanceof Error ? error.stack : String(error));
            }
        }
        if (this.socketsByBrowserSessionId.size > 0) {
            for (const [browserSessionId, sockets] of Array.from(this.socketsByBrowserSessionId.entries())) {
                if (Array.from(sockets).some(client => this.isBrowserSessionExpired(client, now))) {
                    this.evictBrowserSession(browserSessionId, 'expired');
                }
            }
        }
        const sessionIds = Array.from(this.socketsByBrowserSessionId.keys());
        if (sessionIds.length > 0) {
            if (this.mainDataSource) {
                try {
                    const rows = await this.mainDataSource.getRepository(browser_session_entity_1.BrowserSession).findBy({ id: (0, typeorm_2.In)(sessionIds) });
                    const bySessionId = new Map(rows.map(row => [row.id, row]));
                    for (const browserSessionId of sessionIds) {
                        const row = bySessionId.get(browserSessionId);
                        if (!row || row.revokedAt !== null) {
                            this.evictBrowserSession(browserSessionId, 'revoked');
                            continue;
                        }
                        const expiry = (0, api_key_authorization_1.apiKeyExpiryTime)(row.expiresAt);
                        if (expiry !== null && expiry <= now) {
                            this.evictBrowserSession(browserSessionId, 'expired');
                        }
                    }
                }
                catch (error) {
                    this.logger.error('Failed to batch-sweep WebSocket browser sessions', error instanceof Error ? error.stack : String(error));
                }
            }
            else if (this.browserSessionService) {
                for (const browserSessionId of sessionIds) {
                    const sockets = this.socketsByBrowserSessionId.get(browserSessionId);
                    const sampleSocket = sockets?.values().next().value;
                    if (!sampleSocket)
                        continue;
                    const clientIp = this.resolveClientIp(sampleSocket);
                    try {
                        await this.browserSessionService.validateSessionById(browserSessionId, clientIp, undefined, {
                            recordUsage: false,
                        });
                    }
                    catch (error) {
                        if (isKeyRefusal(error)) {
                            const msg = error instanceof Error ? error.message.toLowerCase() : '';
                            const reason = msg.includes('expired') ? 'expired' : 'revoked';
                            this.evictBrowserSession(browserSessionId, reason);
                        }
                        else {
                            this.logger.error(`Failed to re-validate browser session ${browserSessionId} during WebSocket sweep`, error instanceof Error ? error.stack : String(error));
                        }
                    }
                }
            }
        }
    }
    evictionReason(current, sockets, now) {
        if (!sockets || sockets.size === 0)
            return null;
        if (!current)
            return 'deleted';
        if (!current.isActive)
            return 'revoked';
        const expiry = (0, api_key_authorization_1.apiKeyExpiryTime)(current.expiresAt);
        if (expiry !== null && expiry <= now)
            return 'expired';
        const authorization = (0, api_key_authorization_1.apiKeyAuthorizationFingerprint)(current);
        const stale = Array.from(sockets).some(client => this.snapshotFingerprint(client) !== authorization || this.hasDivergentGrant(client));
        return stale ? 'authorization_changed' : null;
    }
    snapshotFingerprint(client) {
        const snapshot = client.data?.apiKey;
        return snapshot ? (0, api_key_authorization_1.apiKeyAuthorizationFingerprint)(snapshot) : '';
    }
    isSnapshotExpired(client, now) {
        const snapshot = client.data?.apiKey;
        const expiry = (0, api_key_authorization_1.apiKeyExpiryTime)(snapshot?.expiresAt);
        return expiry !== null && expiry <= now;
    }
    isBrowserSessionExpired(client, now) {
        const expiresAt = client.data
            ?.browserSessionExpiresAt;
        if (expiresAt === undefined || expiresAt === null)
            return false;
        const expiry = (0, api_key_authorization_1.apiKeyExpiryTime)(expiresAt);
        return expiry !== null && expiry <= now;
    }
    hasDivergentGrant(client) {
        return client.data?.authorizationDiverged === true;
    }
    resolveClientIp(client) {
        const handshake = client.handshake;
        const req = {
            ip: handshake.address,
            socket: { remoteAddress: handshake.address },
            headers: handshake.headers ?? {},
        };
        return (0, ip_1.resolveClientIp)(req, readTrustedProxies());
    }
    trackSocket(keyId, client, browserSessionId) {
        let sockets = this.socketsByKeyId.get(keyId);
        if (!sockets) {
            sockets = new Set();
            this.socketsByKeyId.set(keyId, sockets);
        }
        sockets.add(client);
        if (browserSessionId) {
            let sessionSockets = this.socketsByBrowserSessionId.get(browserSessionId);
            if (!sessionSockets) {
                sessionSockets = new Set();
                this.socketsByBrowserSessionId.set(browserSessionId, sessionSockets);
            }
            sessionSockets.add(client);
        }
    }
    untrackKeySocket(client) {
        const keyId = client.data?.apiKey?.id;
        if (!keyId)
            return;
        const sockets = this.socketsByKeyId.get(keyId);
        if (!sockets)
            return;
        sockets.delete(client);
        if (sockets.size === 0) {
            this.socketsByKeyId.delete(keyId);
        }
    }
    untrackBrowserSessionSocket(client) {
        const browserSessionId = client.data?.browserSessionId;
        if (!browserSessionId)
            return;
        const sessionSockets = this.socketsByBrowserSessionId.get(browserSessionId);
        if (!sessionSockets)
            return;
        sessionSockets.delete(client);
        if (sessionSockets.size === 0) {
            this.socketsByBrowserSessionId.delete(browserSessionId);
        }
    }
    hasLocalRestrictedSocket() {
        return Array.from(this.socketsByKeyId.values()).some(sockets => Array.from(sockets).some(client => this.chatScope.isRestricted(client.data.apiKey)));
    }
    syncRestrictedPresence() {
        if (!this.restrictedPresence || !(0, redis_io_adapter_1.isWsRedisEnabled)())
            return Promise.resolve();
        return this.restrictedPresence.syncLocal(this.hasLocalRestrictedSocket());
    }
    untrackSocket(client) {
        this.untrackKeySocket(client);
        this.untrackBrowserSessionSocket(client);
        void this.syncRestrictedPresence();
    }
    evictApiKey(keyId, reason = 'revoked') {
        const sockets = this.socketsByKeyId.get(keyId);
        if (!sockets || sockets.size === 0)
            return;
        this.logger.log(`Evicting ${sockets.size} WebSocket connection(s) (${reason}) for key ${keyId}`);
        this.socketsByKeyId.delete(keyId);
        const message = EVICTION_MESSAGES[reason];
        for (const client of sockets) {
            this.untrackBrowserSessionSocket(client);
            client.emit('message', this.createError('UNAUTHORIZED', message));
            client.disconnect(true);
        }
        void this.syncRestrictedPresence();
    }
    evictBrowserSession(browserSessionId, reason = 'logged_out') {
        const sockets = this.socketsByBrowserSessionId.get(browserSessionId);
        if (!sockets || sockets.size === 0)
            return;
        this.logger.log(`Evicting ${sockets.size} WebSocket connection(s) (${reason}) for browser session ${browserSessionId}`);
        this.socketsByBrowserSessionId.delete(browserSessionId);
        const message = BROWSER_SESSION_EVICTION_MESSAGES[reason];
        for (const client of sockets) {
            this.untrackKeySocket(client);
            client.emit('message', this.createError('UNAUTHORIZED', message));
            client.disconnect(true);
        }
        void this.syncRestrictedPresence();
    }
    handleConnection(client) {
        const ready = this.authenticate(client);
        client.data.authReady = ready;
        return ready;
    }
    async authenticate(client) {
        const clientIp = this.resolveClientIp(client);
        const handshakeKey = (0, ip_1.limiterKeyForIp)(clientIp);
        const handshakeReservation = {};
        if (!this.handshakeLimiter.allow(handshakeKey, handshakeReservation)) {
            this.logger.warn(`Client ${client.id} rejected: handshake rate limit exceeded (ip: ${clientIp})`);
            this.noteRateLimitViolation('handshake', { ipAddress: clientIp });
            client.emit('message', this.createError('RATE_LIMITED', 'Too many connection attempts, retry later'));
            client.disconnect(true);
            return;
        }
        const handshakeAuth = client.handshake.auth;
        const authKey = typeof handshakeAuth?.apiKey === 'string' ? handshakeAuth.apiKey : undefined;
        const apiKey = authKey || client.handshake.headers['x-api-key'];
        const sessionCookie = !apiKey ? (0, browser_session_util_1.extractBrowserSessionCookie)(client.handshake.headers.cookie) : undefined;
        if (!apiKey && !(sessionCookie && this.browserSessionService)) {
            this.logger.warn(`Client ${client.id} rejected: No API key provided`);
            if ((0, auth_failure_audit_limiter_1.allowUnauthenticatedAuditRow)(clientIp)) {
                void this.auditService.logWarn(audit_log_entity_1.AuditAction.API_KEY_AUTH_FAILED, {
                    ipAddress: clientIp,
                    metadata: { surface: 'websocket' },
                    errorMessage: 'missing API key',
                });
            }
            client.emit('message', this.createError('UNAUTHORIZED', 'API key required'));
            client.disconnect(true);
            return;
        }
        if (!apiKey && sessionCookie) {
            const origin = (0, browser_session_util_1.firstHeaderValue)(client.handshake.headers.origin);
            const trustedProxies = readTrustedProxies();
            const cookieReq = {
                secure: Boolean(client.handshake.secure),
                ip: client.handshake.address,
                socket: { remoteAddress: client.handshake.address },
                headers: client.handshake.headers ?? {},
            };
            if (!(0, browser_session_util_1.isAllowedBrowserWsHandshake)(cookieReq, trustedProxies, process.env.CORS_ORIGINS, process.env.NODE_ENV)) {
                this.logger.warn(`Client ${client.id} rejected: Cross-origin cookie WebSocket handshake refused`);
                if ((0, auth_failure_audit_limiter_1.allowUnauthenticatedAuditRow)(clientIp)) {
                    void this.auditService.logWarn(audit_log_entity_1.AuditAction.API_KEY_AUTH_FAILED, {
                        ipAddress: clientIp,
                        metadata: { surface: 'websocket', authMethod: 'cookie', origin: origin ?? null },
                        errorMessage: 'WebSocket origin not allowed for cookie authentication',
                    });
                }
                client.emit('message', this.createError('UNAUTHORIZED', 'Authentication failed'));
                client.disconnect(true);
                return;
            }
        }
        let refusedKey;
        try {
            let validKey;
            let browserSessionId;
            let browserSessionExpiresAt;
            if (apiKey) {
                validKey = await (0, request_context_1.runWithRequestId)((0, crypto_1.randomUUID)(), () => this.authService.validateApiKey(apiKey, clientIp).catch((error) => {
                    const actor = (0, request_context_1.getRequestActor)();
                    if (actor?.apiKeyId)
                        refusedKey = { id: actor.apiKeyId, name: actor.apiKeyName ?? '' };
                    throw error;
                }));
            }
            else {
                const validated = await (0, request_context_1.runWithRequestId)((0, crypto_1.randomUUID)(), () => this.browserSessionService.validateSessionToken(sessionCookie, clientIp).catch((error) => {
                    const actor = (0, request_context_1.getRequestActor)();
                    if (actor?.apiKeyId)
                        refusedKey = { id: actor.apiKeyId, name: actor.apiKeyName ?? '' };
                    throw error;
                }));
                validKey = validated.apiKey;
                browserSessionId = validated.session.id;
                browserSessionExpiresAt = validated.session.expiresAt ?? null;
            }
            if ((0, api_key_permissions_1.isCapabilityDenied)(validKey, api_key_permissions_1.ApiKeyCapability.EVENTS_READ)) {
                this.logger.warn(`Client ${client.id} rejected: key ${validKey.id} is blocked from events`);
                client.emit('message', this.createError('UNAUTHORIZED', 'API key is blocked from the event stream'));
                client.disconnect(true);
                return;
            }
            const existing = this.socketsByKeyId.get(validKey.id);
            if (existing && existing.size >= this.rateLimits.maxSocketsPerKey) {
                this.logger.warn(`Client ${client.id} rejected: socket cap reached for key ${validKey.id} (${this.rateLimits.maxSocketsPerKey})`);
                this.noteRateLimitViolation('sockets', { apiKeyId: validKey.id, ipAddress: clientIp });
                client.emit('message', this.createError('RATE_LIMITED', `Too many concurrent connections for this API key (max ${this.rateLimits.maxSocketsPerKey})`));
                client.disconnect(true);
                return;
            }
            client.data.apiKey = validKey;
            client.data.apiKeyId = validKey.id;
            if (apiKey) {
                client.data.rawApiKey = apiKey;
            }
            else if (browserSessionId) {
                client.data.browserSessionId = browserSessionId;
                client.data.browserSessionExpiresAt =
                    browserSessionExpiresAt ?? null;
            }
            this.trackSocket(validKey.id, client, browserSessionId);
            this.handshakeLimiter.refund(handshakeKey, handshakeReservation);
            if (client.disconnected) {
                this.untrackSocket(client);
                this.logger.log(`Client ${client.id} authenticated after it had already gone (key: ${validKey.name})`);
                return;
            }
            if (this.chatScope.isRestricted(validKey)) {
                void this.syncRestrictedPresence();
            }
            this.logger.log(`Client connected: ${client.id} (key: ${validKey.name})`);
        }
        catch (error) {
            if (!isKeyRefusal(error)) {
                this.logger.error(`Client ${client.id} rejected: API key could not be checked`, error instanceof Error ? error.stack : String(error));
                client.emit('message', this.createError('INTERNAL_ERROR', KEY_UNREADABLE_MESSAGE));
                client.disconnect(true);
                return;
            }
            this.logger.warn(`Client ${client.id} rejected: Auth error`, {
                error: error instanceof Error ? error.message : String(error),
            });
            if (refusedKey || (0, auth_failure_audit_limiter_1.allowUnauthenticatedAuditRow)(clientIp)) {
                void this.auditService.logWarn(audit_log_entity_1.AuditAction.API_KEY_AUTH_FAILED, {
                    apiKey: refusedKey,
                    ipAddress: clientIp,
                    metadata: { surface: 'websocket' },
                    errorMessage: error instanceof Error ? error.message : String(error),
                });
            }
            client.emit('message', this.createError('UNAUTHORIZED', 'Authentication failed'));
            client.disconnect(true);
        }
    }
    auditAuthorizationRefusal(apiKey, clientIp, message) {
        void this.auditService.logWarn(audit_log_entity_1.AuditAction.API_KEY_AUTH_FAILED, {
            apiKey,
            ipAddress: clientIp,
            metadata: { surface: 'websocket' },
            errorMessage: message,
        });
    }
    handleDisconnect(client) {
        this.untrackSocket(client);
        this.logger.log(`Client disconnected: ${client.id}`);
    }
    reply(client, frame) {
        if (!client.disconnected) {
            client.emit('message', frame);
        }
        return frame;
    }
    async handleMessage(client, incoming) {
        const message = withSafeRequestId(incoming);
        const frameSubject = client.data?.apiKey?.id ??
            (0, ip_1.limiterKeyForIp)(this.resolveClientIp(client));
        if (!this.frameLimiter.allow(frameSubject)) {
            const requestId = message?.requestId;
            this.noteRateLimitViolation('frame', {
                apiKeyId: client.data?.apiKey?.id,
                ipAddress: this.resolveClientIp(client),
            });
            return this.reply(client, this.createError('RATE_LIMITED', 'Frame rate limit exceeded, slow down', requestId));
        }
        await client.data.authReady;
        if (client.disconnected) {
            return undefined;
        }
        switch (message?.type) {
            case 'subscribe':
                return this.reply(client, await this.handleSubscribe(client, message));
            case 'unsubscribe':
                return this.reply(client, this.handleUnsubscribe(client, message));
            case 'ping':
                return this.reply(client, this.handlePing(client, message.requestId));
            default:
                return this.reply(client, this.createError('INVALID_MESSAGE', `Unknown message type`, message?.requestId));
        }
    }
    async handleSubscribe(client, message) {
        const { sessionId, events, requestId } = message;
        if (!sessionId || typeof sessionId !== 'string') {
            return this.createError('INVALID_SESSION', 'sessionId is required', requestId);
        }
        if (!isSessionSelector(sessionId)) {
            return this.createError('INVALID_SESSION', 'sessionId must be "*" or a session id', requestId);
        }
        const rawApiKey = client.data.rawApiKey;
        const browserSessionId = client.data.browserSessionId;
        const clientIp = this.resolveClientIp(client);
        const subscription = { sessionId, cancelled: false };
        let pending = this.pendingSubscriptions.get(client);
        if (!pending) {
            pending = new Set();
            this.pendingSubscriptions.set(client, pending);
        }
        pending.add(subscription);
        let subscriberKey;
        let unreadable = false;
        try {
            if (rawApiKey) {
                subscriberKey = await this.authService.validateApiKey(rawApiKey, clientIp);
            }
            else if (browserSessionId && this.browserSessionService) {
                const validated = await this.browserSessionService.validateSessionById(browserSessionId, clientIp);
                subscriberKey = validated.apiKey;
            }
            else {
                subscriberKey = null;
            }
        }
        catch (error) {
            subscriberKey = null;
            if (isKeyRefusal(error)) {
                void this.auditService.logWarn(audit_log_entity_1.AuditAction.API_KEY_AUTH_FAILED, {
                    apiKey: client.data.apiKey,
                    ipAddress: clientIp,
                    metadata: { surface: 'websocket' },
                    errorMessage: error instanceof Error ? error.message : String(error),
                });
            }
            else {
                unreadable = true;
                this.logger.error(`Subscribe from ${client.id} failed: API key could not be checked`, error instanceof Error ? error.stack : String(error));
            }
        }
        finally {
            pending.delete(subscription);
            if (pending.size === 0)
                this.pendingSubscriptions.delete(client);
        }
        if (unreadable) {
            return this.createError('INTERNAL_ERROR', KEY_UNREADABLE_MESSAGE, requestId);
        }
        if (!subscriberKey) {
            client.emit('message', this.createError('UNAUTHORIZED', 'API key is no longer valid', requestId));
            client.disconnect(true);
            return this.createError('UNAUTHORIZED', 'API key is no longer valid', requestId);
        }
        if ((0, api_key_permissions_1.isCapabilityDenied)(subscriberKey, api_key_permissions_1.ApiKeyCapability.EVENTS_READ)) {
            return this.createError('FORBIDDEN_EVENTS', 'API key is blocked from the event stream', requestId);
        }
        if (client.disconnected) {
            return this.createError('UNAUTHORIZED', 'Connection is closed', requestId);
        }
        const snapshot = client.data.apiKey;
        const chatRestricted = this.chatScope.isRestricted(subscriberKey);
        if ((chatRestricted || this.chatScope.isRestricted(snapshot)) &&
            (0, api_key_authorization_1.apiKeyAuthorizationFingerprint)(subscriberKey) !== this.snapshotFingerprint(client)) {
            const refusal = this.createError('UNAUTHORIZED', EVICTION_MESSAGES.authorization_changed, requestId);
            this.auditAuthorizationRefusal(subscriberKey, clientIp, refusal.message);
            client.emit('message', refusal);
            client.disconnect(true);
            return refusal;
        }
        if ((0, api_key_authorization_1.apiKeyAuthorizationFingerprint)(subscriberKey) !== this.snapshotFingerprint(client)) {
            client.data.authorizationDiverged = true;
        }
        this.syncQrAccess(client, subscriberKey);
        if (!isSessionSubscriptionAllowed(subscriberKey.allowedSessions, sessionId)) {
            return this.createError('FORBIDDEN_SESSION', 'API key is not authorized for this session', requestId);
        }
        if (!events || !Array.isArray(events) || events.length === 0) {
            return this.createError('INVALID_EVENTS', 'events array is required', requestId);
        }
        const validEvents = [
            ...new Set(events.filter(e => e === '*' || ws_messages_dto_1.SUBSCRIBABLE_EVENTS.includes(e))),
        ];
        if (validEvents.length === 0) {
            return this.createError('INVALID_EVENTS', `No valid events. Valid: ${ws_messages_dto_1.SUBSCRIBABLE_EVENTS.join(', ')}, *`, requestId);
        }
        const wildcardCarriesBlocked = ws_messages_dto_1.SUBSCRIBABLE_EVENTS.some(event => (!chatRestricted || CHAT_EVENTS.has(event)) && (0, api_key_permissions_1.isEventDenied)(subscriberKey, event));
        const needsEventFiltering = validEvents.includes('*') && wildcardCarriesBlocked;
        const expandedEvents = needsEventFiltering
            ? [
                ...ws_messages_dto_1.SUBSCRIBABLE_EVENTS.filter(event => event !== 'message.receipt'),
                ...(validEvents.includes('message.receipt') ? ['message.receipt'] : []),
            ]
            : validEvents;
        const permittedEvents = [...new Set(expandedEvents)].filter(event => (!chatRestricted || event === '*' || CHAT_EVENTS.has(event)) && !(0, api_key_permissions_1.isEventDenied)(subscriberKey, event));
        if (permittedEvents.length === 0) {
            return this.createError('FORBIDDEN_EVENTS', 'API key permissions do not allow any requested events', requestId);
        }
        const chats = chatRestricted ? [...this.chatScope.scopeFor(subscriberKey).allowed] : undefined;
        if (chats && permittedEvents.length * chats.length > MAX_ROOMS_PER_SOCKET) {
            const fewer = wildcardCarriesBlocked ? 'name fewer events' : 'name fewer events or use "*"';
            const remedy = chats.length <= MAX_ROOMS_PER_SOCKET ? fewer : 'shorten the allowlist';
            return this.createError('TOO_MANY_SUBSCRIPTIONS', `This key's chat allowlist makes every event ${chats.length} subscriptions and a connection may hold at most ${MAX_ROOMS_PER_SOCKET}; ${remedy}`, requestId);
        }
        const rooms = permittedEvents.flatMap(event => chats ? chats.map(chatId => chatRoom(sessionId, event, chatId)) : [(0, ws_messages_dto_1.buildRoomName)(sessionId, event)]);
        if (rooms.length === 0) {
            return this.createError('FORBIDDEN_EVENTS', 'API key has no valid chats to subscribe to', requestId);
        }
        const held = [...client.rooms].filter(room => room.startsWith('session:')).length;
        const newRooms = rooms.filter(room => !client.rooms.has(room)).length;
        if (held + newRooms > MAX_ROOMS_PER_SOCKET) {
            return this.createError('TOO_MANY_SUBSCRIPTIONS', TOO_MANY_SUBSCRIPTIONS_MESSAGE, requestId);
        }
        if (subscription.cancelled) {
            return this.createError('SUBSCRIPTION_CANCELLED', 'Subscription was cancelled', requestId);
        }
        for (const room of rooms) {
            void client.join(room);
        }
        if (chatRestricted) {
            await this.syncRestrictedPresence();
        }
        this.logger.debug(`Client ${client.id} subscribed to: ${rooms.join(', ')}`);
        return {
            type: 'subscribed',
            sessionId,
            events: permittedEvents,
            requestId,
            timestamp: new Date().toISOString(),
        };
    }
    syncQrAccess(client, apiKey) {
        if (apiKey.role && QR_ALLOWED_ROLES.has(apiKey.role) && !(0, api_key_permissions_1.isEventDenied)(apiKey, 'session.qr')) {
            void client.leave(exports.QR_DENIED_ROOM);
        }
        else {
            void client.join(exports.QR_DENIED_ROOM);
        }
    }
    handleUnsubscribe(client, message) {
        const { sessionId, requestId } = message;
        if (!sessionId || typeof sessionId !== 'string') {
            return this.createError('INVALID_SESSION', 'sessionId is required', requestId);
        }
        if (!isSessionSelector(sessionId)) {
            return this.createError('INVALID_SESSION', 'sessionId must be "*" or a session id', requestId);
        }
        for (const subscription of this.pendingSubscriptions.get(client) ?? []) {
            if (sessionId === '*' || subscription.sessionId === sessionId)
                subscription.cancelled = true;
        }
        const clientRooms = Array.from(client.rooms);
        const sessionPrefix = `session:${sessionId}:`;
        for (const room of clientRooms) {
            if (room.startsWith(sessionPrefix) || (sessionId === '*' && room.startsWith('session:'))) {
                void client.leave(room);
            }
        }
        this.logger.debug(`Client ${client.id} unsubscribed from session: ${sessionId}`);
        return {
            type: 'unsubscribed',
            sessionId,
            requestId,
            timestamp: new Date().toISOString(),
        };
    }
    handlePing(_client, requestId) {
        return {
            type: 'pong',
            requestId,
            timestamp: new Date().toISOString(),
        };
    }
    createError(code, message, requestId) {
        return {
            type: 'error',
            code,
            message,
            requestId,
            timestamp: new Date().toISOString(),
        };
    }
    noteRateLimitViolation(kind, subject) {
        const mapKey = `${kind}:${subject.apiKeyId ?? (subject.ipAddress ? (0, ip_1.limiterKeyForIp)(subject.ipAddress) : 'unknown')}`;
        const now = Date.now();
        const prior = this.violations.get(mapKey);
        if (prior && now - prior.since < EventsGateway_1.VIOLATION_AUDIT_WINDOW_MS) {
            prior.count += 1;
            return;
        }
        const suppressed = prior?.count ?? 0;
        this.violations.delete(mapKey);
        this.violations.set(mapKey, { count: 0, since: now });
        while (this.violations.size > EventsGateway_1.MAX_VIOLATION_KEYS) {
            const oldest = this.violations.keys().next().value;
            if (oldest === undefined)
                break;
            this.violations.delete(oldest);
        }
        void this.auditService.logWarn(audit_log_entity_1.AuditAction.RATE_LIMIT_EXCEEDED, {
            apiKey: subject.apiKeyId ? { id: subject.apiKeyId } : undefined,
            ipAddress: subject.ipAddress,
            metadata: { surface: 'websocket', kind, suppressed },
            errorMessage: `websocket ${kind} rate limit exceeded`,
        });
    }
    emitToRooms(sessionId, event, data, exceptRoom) {
        if (this.destroyed)
            return;
        const eventMessage = {
            type: 'event',
            payload: { event, sessionId, data },
            timestamp: new Date().toISOString(),
        };
        const named = this.server.to((0, ws_messages_dto_1.buildRoomName)(sessionId, event)).to((0, ws_messages_dto_1.buildRoomName)('*', event));
        const broadcast = wildcard_events_1.WILDCARD_EXCLUDED_EVENTS.includes(event)
            ? named
            : named.to((0, ws_messages_dto_1.buildRoomName)(sessionId, '*')).to((0, ws_messages_dto_1.buildRoomName)('*', '*'));
        (exceptRoom ? broadcast.except(exceptRoom) : broadcast).emit('message', eventMessage);
        if (!CHAT_EVENTS.has(event) || data === null || typeof data !== 'object')
            return;
        if (this.destroyed)
            return;
        const value = data;
        const chatId = event.startsWith('group.') ? value.groupId : value.chatId;
        if (typeof chatId !== 'string' || !chatId.trim())
            return;
        const localRestricted = this.hasLocalRestrictedSocket();
        if (!(0, redis_io_adapter_1.isWsRedisEnabled)() && !localRestricted) {
            return;
        }
        const idsPromise = localRestricted || !this.restrictedPresence
            ? this.chatIds(sessionId, chatId)
            : this.restrictedPresence
                .hasRestrictedNodes()
                .then(hasAny => (hasAny ? this.chatIds(sessionId, chatId) : undefined));
        void idsPromise.catch(() => undefined);
        if (this.destroyed)
            return;
        let queue = this.chatDeliveries.get(sessionId);
        if (!queue) {
            queue = [];
            this.chatDeliveries.set(sessionId, queue);
        }
        let chatCount = 0;
        let oldestChatIdx = -1;
        for (let idx = 0; idx < queue.length; idx++) {
            if (queue[idx].chatId === chatId) {
                if (oldestChatIdx === -1)
                    oldestChatIdx = idx;
                chatCount++;
            }
        }
        if (chatCount >= MAX_CHAT_DELIVERIES_PER_CHAT && oldestChatIdx !== -1) {
            queue.splice(oldestChatIdx, 1);
            this.noteDroppedChatDelivery(`${sessionId}:${chatId}`, 'chat', MAX_CHAT_DELIVERIES_PER_CHAT);
        }
        else if (queue.length >= MAX_CHAT_DELIVERIES_PER_SESSION) {
            const dropped = queue.shift();
            if (dropped) {
                this.noteDroppedChatDelivery(`${sessionId}:${dropped.chatId}`, 'session', MAX_CHAT_DELIVERIES_PER_SESSION);
            }
        }
        queue.push({ event, chatId, sessionId, eventMessage, idsPromise });
        if (!this.chatDeliveryActive.has(sessionId)) {
            this.chatDeliveryActive.add(sessionId);
            void this.drainChatDeliveries(sessionId);
        }
    }
    noteDroppedChatDelivery(queueKey, scope, maxQueued) {
        const now = Date.now();
        const warnKey = `${scope}:${queueKey}`;
        const state = this.chatDeliveryDropWarn.get(warnKey) ?? { at: -Infinity, dropped: 0 };
        state.dropped++;
        if (now - state.at >= CHAT_DELIVERY_DROP_WARN_INTERVAL_MS) {
            const dropped = state.dropped;
            state.at = now;
            state.dropped = 0;
            this.logger.warn(scope === 'chat'
                ? 'Dropped oldest queued WebSocket chat delivery at per-chat depth cap'
                : 'Dropped oldest queued WebSocket chat delivery at per-session depth cap', {
                scope,
                queueKey,
                dropped,
                maxQueued,
            });
        }
        this.chatDeliveryDropWarn.delete(warnKey);
        this.chatDeliveryDropWarn.set(warnKey, state);
        while (this.chatDeliveryDropWarn.size > CHAT_DELIVERY_DROP_WARN_MAX) {
            const oldest = this.chatDeliveryDropWarn.keys().next().value;
            if (oldest === undefined)
                break;
            this.chatDeliveryDropWarn.delete(oldest);
        }
    }
    async drainChatDeliveries(sessionId) {
        if (this.destroyed)
            return;
        try {
            while (!this.destroyed) {
                const queue = this.chatDeliveries.get(sessionId);
                const item = queue?.shift();
                if (!item)
                    break;
                try {
                    const ids = await item.idsPromise;
                    if (this.destroyed || !ids?.length)
                        continue;
                    const rooms = ids.flatMap(id => {
                        const namedRooms = [chatRoom(item.sessionId, item.event, id), chatRoom('*', item.event, id)];
                        return wildcard_events_1.WILDCARD_EXCLUDED_EVENTS.includes(item.event)
                            ? namedRooms
                            : [...namedRooms, chatRoom(item.sessionId, '*', id), chatRoom('*', '*', id)];
                    });
                    this.server.to(rooms).emit('message', item.eventMessage);
                }
                catch (error) {
                    this.logger.warn('Could not resolve chat identity for WebSocket delivery', {
                        error: error instanceof Error ? error.message : String(error),
                    });
                }
            }
        }
        finally {
            this.chatDeliveryActive.delete(sessionId);
            const remaining = this.chatDeliveries.get(sessionId);
            if (this.destroyed || (remaining && remaining.length === 0)) {
                this.chatDeliveries.delete(sessionId);
            }
            else if (remaining && remaining.length > 0 && !this.chatDeliveryActive.has(sessionId)) {
                this.chatDeliveryActive.add(sessionId);
                void this.drainChatDeliveries(sessionId);
            }
        }
    }
    invalidateChatIdsMemo(chatId) {
        if (!chatId) {
            this.chatIdsMemo.clear();
            return;
        }
        const target = (0, wa_id_1.parseWaId)(chatId);
        const targetPhoneDigits = target.kind === 'user'
            ? target.userPart
            : target.kind === 'unknown' && /^\d+$/.test(target.userPart)
                ? target.userPart
                : null;
        for (const memoKey of this.chatIdsMemo.keys()) {
            const sep = memoKey.indexOf('\n');
            const entryChatId = sep === -1 ? memoKey : memoKey.slice(sep + 1);
            if (entryChatId === chatId) {
                this.chatIdsMemo.delete(memoKey);
                continue;
            }
            const entry = (0, wa_id_1.parseWaId)(entryChatId);
            if ((target.kind === 'user' || target.kind === 'lid') &&
                entry.kind === target.kind &&
                entry.userPart === target.userPart) {
                this.chatIdsMemo.delete(memoKey);
                continue;
            }
            if (targetPhoneDigits !== null &&
                ((entry.kind === 'user' && entry.userPart === targetPhoneDigits) ||
                    (entry.kind === 'unknown' && /^\d+$/.test(entry.userPart) && entry.userPart === targetPhoneDigits))) {
                this.chatIdsMemo.delete(memoKey);
            }
        }
    }
    chatIds(sessionId, chatId) {
        const memoKey = `${sessionId}\n${chatId}`;
        const memoized = this.chatIdsMemo.get(memoKey);
        if (memoized && memoized.expiresAt > Date.now())
            return memoized.ids;
        const ids = this.chatScope.idsForFilter({ allowedChats: [chatId] });
        const entry = { ids, expiresAt: Date.now() + exports.CHAT_IDS_MEMO_TTL_MS };
        this.chatIdsMemo.delete(memoKey);
        this.chatIdsMemo.set(memoKey, entry);
        if (this.chatIdsMemo.size > exports.CHAT_IDS_MEMO_MAX) {
            const oldest = this.chatIdsMemo.keys().next().value;
            if (oldest !== undefined)
                this.chatIdsMemo.delete(oldest);
        }
        const forget = () => {
            if (this.chatIdsMemo.get(memoKey) === entry)
                this.chatIdsMemo.delete(memoKey);
        };
        void ids.catch(forget);
        return ids;
    }
    emitSessionStatus(sessionId, status, data) {
        this.emitToRooms(sessionId, 'session.status', { status, ...data });
    }
    emitSessionAuthenticated(sessionId, data) {
        this.emitToRooms(sessionId, 'session.authenticated', data);
    }
    emitSessionDisconnected(sessionId, data) {
        this.emitToRooms(sessionId, 'session.disconnected', data);
    }
    emitSessionRestriction(sessionId, data) {
        this.emitToRooms(sessionId, 'session.restriction', data);
    }
    emitCallAccepted(sessionId, data) {
        this.emitToRooms(sessionId, 'call.accepted', data);
    }
    emitCallRejected(sessionId, data) {
        this.emitToRooms(sessionId, 'call.rejected', data);
    }
    emitCallMissed(sessionId, data) {
        this.emitToRooms(sessionId, 'call.missed', data);
    }
    emitPresenceUpdate(sessionId, data) {
        this.emitToRooms(sessionId, 'presence.update', data);
    }
    emitEventResponse(sessionId, data) {
        this.emitToRooms(sessionId, 'event.response', data);
    }
    emitPollVote(sessionId, data) {
        this.emitToRooms(sessionId, 'poll.vote', data);
    }
    emitQRCode(sessionId, qrCode) {
        this.emitToRooms(sessionId, 'session.qr', { qrCode }, exports.QR_DENIED_ROOM);
    }
    messageMediaInlineMaxBytes() {
        return this.configService.get('webhook.mediaInlineMaxBytes', inline_media_1.DEFAULT_WEBHOOK_MEDIA_INLINE_MAX_BYTES);
    }
    emitMessage(sessionId, message) {
        this.emitToRooms(sessionId, 'message.received', this.shedMessageMedia(message));
    }
    emitMessageSent(sessionId, message) {
        this.emitToRooms(sessionId, 'message.sent', this.shedMessageMedia(message));
    }
    shedMessageMedia(message) {
        return (0, inline_media_1.shedInlineMedia)(message, this.messageMediaInlineMaxBytes());
    }
    emitMessageAck(sessionId, data) {
        this.emitToRooms(sessionId, 'message.ack', data);
    }
    emitMessageReceipt(sessionId, data) {
        this.emitToRooms(sessionId, 'message.receipt', data);
    }
    emitMessageRevoked(sessionId, message) {
        this.emitToRooms(sessionId, 'message.revoked', message);
    }
    emitMessageReaction(sessionId, data) {
        this.emitToRooms(sessionId, 'message.reaction', data);
    }
    emitMessageEdited(sessionId, data) {
        this.emitToRooms(sessionId, 'message.edited', data);
    }
    emitGroupJoin(sessionId, data) {
        this.emitToRooms(sessionId, 'group.join', data);
    }
    emitGroupLeave(sessionId, data) {
        this.emitToRooms(sessionId, 'group.leave', data);
    }
    emitGroupUpdate(sessionId, data) {
        this.emitToRooms(sessionId, 'group.update', data);
    }
    emitGroupJoinRequest(sessionId, data) {
        this.emitToRooms(sessionId, 'group.join_request', data);
    }
    emitCallReceived(sessionId, data) {
        this.emitToRooms(sessionId, 'call.received', data);
    }
    emitStatusReceived(sessionId, data) {
        this.emitToRooms(sessionId, 'status.received', data);
    }
};
exports.EventsGateway = EventsGateway;
__decorate([
    (0, websockets_1.WebSocketServer)(),
    __metadata("design:type", socket_io_1.Server)
], EventsGateway.prototype, "server", void 0);
__decorate([
    (0, websockets_1.SubscribeMessage)('message'),
    __param(0, (0, websockets_1.ConnectedSocket)()),
    __param(1, (0, websockets_1.MessageBody)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [socket_io_1.Socket, Object]),
    __metadata("design:returntype", Promise)
], EventsGateway.prototype, "handleMessage", null);
exports.EventsGateway = EventsGateway = EventsGateway_1 = __decorate([
    (0, websockets_1.WebSocketGateway)({
        cors: resolveWsCorsConfig(),
        namespace: '/events',
        maxHttpBufferSize: exports.WS_MAX_FRAME_BYTES,
    }),
    __param(4, (0, common_1.Optional)()),
    __param(4, (0, common_1.Inject)((0, common_1.forwardRef)(() => browser_session_service_1.BrowserSessionService))),
    __param(5, (0, common_1.Optional)()),
    __param(6, (0, common_1.Optional)()),
    __param(6, (0, common_1.Inject)(ws_restricted_presence_1.WS_RESTRICTED_PRESENCE_TRACKER)),
    __param(7, (0, common_1.Optional)()),
    __param(7, (0, typeorm_1.InjectDataSource)('main')),
    __metadata("design:paramtypes", [auth_service_1.AuthService,
        audit_service_1.AuditService,
        config_1.ConfigService,
        chat_scope_service_1.ChatScopeService,
        browser_session_service_1.BrowserSessionService,
        lid_mapping_store_service_1.LidMappingStoreService,
        ws_restricted_presence_1.WsRestrictedPresenceTracker,
        typeorm_2.DataSource])
], EventsGateway);
//# sourceMappingURL=events.gateway.js.map