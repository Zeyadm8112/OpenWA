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
exports.BrowserSessionService = exports.MAX_BROWSER_SESSIONS_GLOBAL = exports.MAX_BROWSER_SESSIONS_PER_KEY = void 0;
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const core_1 = require("@nestjs/core");
const typeorm_1 = require("@nestjs/typeorm");
const typeorm_2 = require("typeorm");
const crypto_1 = require("crypto");
const browser_session_entity_1 = require("./entities/browser-session.entity");
const auth_service_1 = require("./auth.service");
const active_key_index_1 = require("./active-key-index");
const browser_session_util_1 = require("./browser-session.util");
const logger_service_1 = require("../../common/services/logger.service");
const events_gateway_1 = require("../events/events.gateway");
const PRUNE_INTERVAL_MS = 15 * 60 * 1000;
const REVOKED_RETENTION_MS = 24 * 60 * 60 * 1000;
exports.MAX_BROWSER_SESSIONS_PER_KEY = 25;
exports.MAX_BROWSER_SESSIONS_GLOBAL = 10_000;
let BrowserSessionService = class BrowserSessionService {
    sessionRepository;
    authService;
    moduleRef;
    keyIndex;
    configService;
    logger = (0, logger_service_1.createLogger)('BrowserSessionService');
    pruneTimer;
    maxSessionsPerKey = exports.MAX_BROWSER_SESSIONS_PER_KEY;
    maxSessionsGlobal = exports.MAX_BROWSER_SESSIONS_GLOBAL;
    lastIssuedAtMs = 0;
    constructor(sessionRepository, authService, moduleRef, keyIndex, configService) {
        this.sessionRepository = sessionRepository;
        this.authService = authService;
        this.moduleRef = moduleRef;
        this.keyIndex = keyIndex;
        this.configService = configService;
    }
    onApplicationBootstrap() {
        void this.pruneExpired().catch(error => this.logger.warn('Failed to prune expired browser sessions on boot', {
            error: error instanceof Error ? error.message : String(error),
        }));
        this.pruneTimer = setInterval(() => {
            void this.pruneExpired().catch(error => this.logger.warn('Failed to prune expired browser sessions', {
                error: error instanceof Error ? error.message : String(error),
            }));
        }, PRUNE_INTERVAL_MS);
        this.pruneTimer.unref?.();
    }
    onModuleDestroy() {
        if (this.pruneTimer) {
            clearInterval(this.pruneTimer);
            this.pruneTimer = undefined;
        }
    }
    async createSession(apiKey) {
        const nowMs = Math.max(Date.now(), this.lastIssuedAtMs + 1);
        this.lastIssuedAtMs = nowMs;
        const now = new Date(nowMs);
        await this.enforceSessionCaps(apiKey.id, now);
        const token = (0, crypto_1.randomBytes)(32).toString('base64url');
        const tokenHash = (0, browser_session_util_1.hashBrowserSessionToken)(token, process.env.API_KEY_PEPPER);
        const configuredTtl = this.configService?.get('auth.dashboardSessionTtlMs');
        const ttlMs = typeof configuredTtl === 'number' && Number.isSafeInteger(configuredTtl) && configuredTtl > 0
            ? Math.min(browser_session_util_1.MAX_BROWSER_SESSION_TTL_MS, Math.max(browser_session_util_1.MIN_BROWSER_SESSION_TTL_MS, configuredTtl))
            : (0, browser_session_util_1.resolveBrowserSessionTtlMs)(process.env.DASHBOARD_SESSION_TTL_MS);
        const expiresAt = new Date(nowMs + ttlMs);
        const entity = this.sessionRepository.create({
            tokenHash,
            apiKeyId: apiKey.id,
            createdAt: now,
            expiresAt,
            revokedAt: null,
        });
        const session = await this.sessionRepository.save(entity, { transaction: false });
        this.keyIndex?.refreshSoon();
        return { token, session, ttlMs };
    }
    async enforceSessionCaps(apiKeyId, now) {
        const activeForKey = await this.sessionRepository.find({
            select: { id: true },
            where: { apiKeyId, revokedAt: (0, typeorm_2.IsNull)(), expiresAt: (0, typeorm_2.MoreThan)(now) },
            order: { createdAt: 'ASC', id: 'ASC' },
        });
        if (activeForKey.length >= this.maxSessionsPerKey) {
            const toEvict = activeForKey.slice(0, activeForKey.length - this.maxSessionsPerKey + 1).map(row => row.id);
            await this.sessionRepository.update({ id: (0, typeorm_2.In)(toEvict), revokedAt: (0, typeorm_2.IsNull)() }, { revokedAt: now });
            for (const id of toEvict)
                this.evictSessionSockets(id, 'revoked');
        }
        let activeGlobal = await this.sessionRepository.count({
            where: { revokedAt: (0, typeorm_2.IsNull)(), expiresAt: (0, typeorm_2.MoreThan)(now) },
        });
        if (activeGlobal >= this.maxSessionsGlobal) {
            await this.pruneExpired(now);
            activeGlobal = await this.sessionRepository.count({
                where: { revokedAt: (0, typeorm_2.IsNull)(), expiresAt: (0, typeorm_2.MoreThan)(now) },
            });
            if (activeGlobal >= this.maxSessionsGlobal) {
                const excess = activeGlobal - this.maxSessionsGlobal + 1;
                const oldest = await this.sessionRepository.find({
                    select: { id: true },
                    where: { revokedAt: (0, typeorm_2.IsNull)(), expiresAt: (0, typeorm_2.MoreThan)(now) },
                    order: { createdAt: 'ASC', id: 'ASC' },
                    take: excess,
                });
                if (oldest.length > 0) {
                    const ids = oldest.map(row => row.id);
                    await this.sessionRepository.update({ id: (0, typeorm_2.In)(ids), revokedAt: (0, typeorm_2.IsNull)() }, { revokedAt: now });
                    for (const id of ids)
                        this.evictSessionSockets(id, 'revoked');
                }
            }
        }
    }
    async validateSessionToken(rawToken, clientIp, sessionId, opts) {
        const trimmed = rawToken?.trim();
        if (!trimmed) {
            throw new auth_service_1.UnresolvedApiKeyException('Invalid session');
        }
        const tokenHash = (0, browser_session_util_1.hashBrowserSessionToken)(trimmed, process.env.API_KEY_PEPPER);
        const session = await this.sessionRepository.findOne({ where: { tokenHash } });
        return this.verifySessionAndApiKey(session, clientIp, sessionId, opts);
    }
    async validateSessionById(browserSessionId, clientIp, sessionId, opts) {
        const session = await this.sessionRepository.findOne({ where: { id: browserSessionId } });
        return this.verifySessionAndApiKey(session, clientIp, sessionId, opts);
    }
    async revokeByToken(rawToken) {
        const trimmed = rawToken?.trim();
        if (!trimmed)
            return null;
        const tokenHash = (0, browser_session_util_1.hashBrowserSessionToken)(trimmed, process.env.API_KEY_PEPPER);
        const session = await this.sessionRepository.findOne({ where: { tokenHash } });
        if (!session)
            return null;
        let revoked = false;
        if (!session.revokedAt) {
            const result = await this.sessionRepository.update({ id: session.id, revokedAt: (0, typeorm_2.IsNull)() }, { revokedAt: new Date() });
            revoked = Boolean(result.affected);
            this.keyIndex?.refreshSoon();
        }
        this.evictSessionSockets(session.id, 'logged_out');
        return revoked ? session : null;
    }
    async revokeByApiKeyId(apiKeyId) {
        await this.sessionRepository.update({ apiKeyId, revokedAt: (0, typeorm_2.IsNull)() }, { revokedAt: new Date() });
        this.keyIndex?.refreshSoon();
    }
    async pruneExpired(now = new Date()) {
        const revokedCutoff = new Date(now.getTime() - REVOKED_RETENTION_MS);
        const expiredResult = await this.sessionRepository.delete({ expiresAt: (0, typeorm_2.LessThanOrEqual)(now) });
        const revokedResult = await this.sessionRepository.delete({ revokedAt: (0, typeorm_2.LessThanOrEqual)(revokedCutoff) });
        return (expiredResult.affected ?? 0) + (revokedResult.affected ?? 0);
    }
    async verifySessionAndApiKey(session, clientIp, sessionId, opts) {
        if (!session) {
            throw new auth_service_1.UnresolvedApiKeyException('Invalid session');
        }
        if (session.revokedAt !== null) {
            throw new auth_service_1.UnresolvedApiKeyException('Session has been revoked');
        }
        if (!(session.expiresAt >= new Date())) {
            throw new auth_service_1.UnresolvedApiKeyException('Session has expired');
        }
        const apiKey = await this.authService.validateApiKeyById(session.apiKeyId, clientIp, sessionId, opts);
        return { session, apiKey };
    }
    evictSessionSockets(browserSessionId, reason) {
        if (!this.moduleRef)
            return;
        try {
            const gateway = this.moduleRef.get(events_gateway_1.EventsGateway, { strict: false });
            gateway?.evictBrowserSession(browserSessionId, reason);
        }
        catch (error) {
            this.logger.warn(`Failed to evict WebSocket sockets for browser session ${browserSessionId}`, {
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }
};
exports.BrowserSessionService = BrowserSessionService;
exports.BrowserSessionService = BrowserSessionService = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, typeorm_1.InjectRepository)(browser_session_entity_1.BrowserSession, 'main')),
    __param(1, (0, common_1.Inject)((0, common_1.forwardRef)(() => auth_service_1.AuthService))),
    __param(2, (0, common_1.Optional)()),
    __param(3, (0, common_1.Optional)()),
    __param(4, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [typeorm_2.Repository,
        auth_service_1.AuthService,
        core_1.ModuleRef,
        active_key_index_1.ActiveKeyIndex,
        config_1.ConfigService])
], BrowserSessionService);
//# sourceMappingURL=browser-session.service.js.map