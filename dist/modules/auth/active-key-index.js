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
exports.ActiveKeyIndex = void 0;
const common_1 = require("@nestjs/common");
const typeorm_1 = require("@nestjs/typeorm");
const typeorm_2 = require("typeorm");
const api_key_entity_1 = require("./entities/api-key.entity");
const browser_session_entity_1 = require("./entities/browser-session.entity");
const api_key_hash_1 = require("./api-key-hash");
const api_key_permissions_1 = require("./api-key-permissions");
const browser_session_util_1 = require("./browser-session.util");
const bearer_token_1 = require("../../common/security/bearer-token");
const ip_1 = require("../../common/utils/ip");
const logger_service_1 = require("../../common/services/logger.service");
const REFRESH_INTERVAL_MS = 30_000;
const FORCED_REFRESH_INTERVAL_MS = 1_000;
let ActiveKeyIndex = class ActiveKeyIndex {
    apiKeyRepository;
    browserSessionRepository;
    logger = (0, logger_service_1.createLogger)('ActiveKeyIndex');
    keys = new Map();
    keysById = new Map();
    sessions = new Map();
    timer;
    loading;
    reloadAgain = false;
    forcedAt = 0;
    destroyed = false;
    constructor(apiKeyRepository, browserSessionRepository) {
        this.apiKeyRepository = apiKeyRepository;
        this.browserSessionRepository = browserSessionRepository;
    }
    async onApplicationBootstrap() {
        this.refreshSoon();
        await this.loading;
        this.timer = setInterval(() => this.refreshSoon(), REFRESH_INTERVAL_MS);
        this.timer.unref();
    }
    onModuleDestroy() {
        this.destroyed = true;
        clearInterval(this.timer);
        this.timer = undefined;
    }
    refreshSoon() {
        if (this.destroyed)
            return;
        if (this.loading) {
            this.reloadAgain = true;
            return;
        }
        this.loading = (async () => {
            try {
                do {
                    this.reloadAgain = false;
                    await this.load();
                } while (this.reloadAgain && !this.destroyed);
            }
            finally {
                this.loading = undefined;
            }
        })();
    }
    async refresh() {
        if (Date.now() - this.forcedAt >= FORCED_REFRESH_INTERVAL_MS) {
            this.forcedAt = Date.now();
            this.refreshSoon();
        }
        await this.loading;
    }
    recognise(headers, clientIp, path) {
        const presented = (0, bearer_token_1.presentedApiKey)(headers);
        if (presented !== undefined) {
            const trimmed = presented.trim();
            if (!trimmed)
                return undefined;
            const keyHash = (0, api_key_hash_1.hashApiKey)(trimmed, process.env.API_KEY_PEPPER);
            const key = this.keys.get(keyHash);
            if (!key || !this.isKeyUsable(key, clientIp))
                return undefined;
            return keyHash;
        }
        if ((0, browser_session_util_1.isCookieAuthDisallowedPath)(path))
            return undefined;
        const cookieToken = (0, browser_session_util_1.extractBrowserSessionCookie)(headers.cookie);
        if (!cookieToken)
            return undefined;
        const tokenHash = (0, browser_session_util_1.hashBrowserSessionToken)(cookieToken, process.env.API_KEY_PEPPER);
        const session = this.sessions.get(tokenHash);
        if (!session || !(session.expiresAt >= new Date()))
            return undefined;
        const key = this.keysById.get(session.apiKeyId);
        if (!key || !this.isKeyUsable(key, clientIp))
            return undefined;
        return key.keyHash;
    }
    isUnrestrictedAdmin(headers, clientIp, path) {
        const keyHash = this.recognise(headers, clientIp, path);
        return keyHash !== undefined && this.keys.get(keyHash)?.unrestrictedAdmin === true;
    }
    isKeyUsable(key, clientIp) {
        if (key.expiresAt && !(key.expiresAt >= new Date()))
            return false;
        if (key.allowedIps?.length && !key.allowedIps.some(entry => (0, ip_1.ipMatches)(clientIp, entry)))
            return false;
        return true;
    }
    async load() {
        try {
            const rows = await this.apiKeyRepository.find({
                select: {
                    id: true,
                    keyHash: true,
                    allowedIps: true,
                    expiresAt: true,
                    role: true,
                    allowedSessions: true,
                    allowedChats: true,
                    deniedPermissions: true,
                },
                where: { isActive: true },
            });
            const nextKeys = new Map();
            const nextKeysById = new Map();
            for (const row of rows) {
                const entry = {
                    keyHash: row.keyHash,
                    allowedIps: row.allowedIps,
                    expiresAt: row.expiresAt,
                    unrestrictedAdmin: row.role === api_key_entity_1.ApiKeyRole.ADMIN &&
                        !row.allowedSessions?.length &&
                        !row.allowedChats?.length &&
                        !(0, api_key_permissions_1.hasBlockedCapabilities)(row),
                };
                nextKeys.set(row.keyHash, entry);
                if (row.id)
                    nextKeysById.set(row.id, entry);
            }
            this.keys = nextKeys;
            this.keysById = nextKeysById;
            if (this.browserSessionRepository) {
                const now = new Date();
                const sessionRows = await this.browserSessionRepository.find({
                    select: { tokenHash: true, apiKeyId: true, expiresAt: true },
                    where: { revokedAt: (0, typeorm_2.IsNull)(), expiresAt: (0, typeorm_2.MoreThan)(now) },
                });
                this.sessions = new Map(sessionRows.map(row => [row.tokenHash, { apiKeyId: row.apiKeyId, expiresAt: row.expiresAt }]));
            }
        }
        catch (error) {
            this.logger.warn('Could not refresh the active API key index; keeping the previous one', {
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }
};
exports.ActiveKeyIndex = ActiveKeyIndex;
exports.ActiveKeyIndex = ActiveKeyIndex = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, typeorm_1.InjectRepository)(api_key_entity_1.ApiKey, 'main')),
    __param(1, (0, common_1.Optional)()),
    __param(1, (0, typeorm_1.InjectRepository)(browser_session_entity_1.BrowserSession, 'main')),
    __metadata("design:paramtypes", [typeorm_2.Repository,
        typeorm_2.Repository])
], ActiveKeyIndex);
//# sourceMappingURL=active-key-index.js.map