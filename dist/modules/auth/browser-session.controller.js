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
exports.BrowserSessionController = void 0;
const common_1 = require("@nestjs/common");
const swagger_1 = require("@nestjs/swagger");
const config_1 = require("@nestjs/config");
const auth_decorators_1 = require("./decorators/auth.decorators");
const dto_1 = require("./dto");
const browser_session_service_1 = require("./browser-session.service");
const browser_session_util_1 = require("./browser-session.util");
const engine_factory_1 = require("../../engine/engine.factory");
const bearer_token_1 = require("../../common/security/bearer-token");
const ip_1 = require("../../common/utils/ip");
const audit_service_1 = require("../audit/audit.service");
const audit_log_entity_1 = require("../audit/entities/audit-log.entity");
const auth_service_1 = require("./auth.service");
const logger_service_1 = require("../../common/services/logger.service");
const api_key_permissions_1 = require("./api-key-permissions");
let BrowserSessionController = class BrowserSessionController {
    browserSessionService;
    engineFactory;
    configService;
    auditService;
    authService;
    logger = (0, logger_service_1.createLogger)('BrowserSessionController');
    insecureCookieWarned = false;
    constructor(browserSessionService, engineFactory, configService, auditService, authService) {
        this.browserSessionService = browserSessionService;
        this.engineFactory = engineFactory;
        this.configService = configService;
        this.auditService = auditService;
        this.authService = authService;
    }
    auditContext(req, apiKey) {
        return {
            apiKey,
            ipAddress: (0, ip_1.resolveClientIp)(req, this.configService.get('security.trustedProxies') ?? []),
            userAgent: req.headers?.['user-agent'],
            method: req.method,
            path: req.path,
        };
    }
    async revokeAndAudit(req, token) {
        const ended = await this.browserSessionService.revokeByToken(token);
        if (!ended)
            return;
        const owner = await this.authService.findAuthorizationStates([ended.apiKeyId]).then(([found]) => found, () => undefined);
        await this.auditService.logInfo(audit_log_entity_1.AuditAction.BROWSER_SESSION_ENDED, {
            ...this.auditContext(req, owner ?? { id: ended.apiKeyId }),
            metadata: { browserSessionId: ended.id },
        });
    }
    async createSession(apiKey, req, res) {
        if (!apiKey || !(0, bearer_token_1.presentedApiKey)(req.headers)) {
            throw new common_1.UnauthorizedException('API key header is required');
        }
        const priorToken = (0, browser_session_util_1.extractBrowserSessionCookie)(req.headers?.cookie);
        if (priorToken) {
            await this.revokeAndAudit(req, priorToken);
        }
        const { token, session, ttlMs } = await this.browserSessionService.createSession(apiKey);
        await this.auditService.logInfo(audit_log_entity_1.AuditAction.BROWSER_SESSION_CREATED, {
            ...this.auditContext(req, apiKey),
            metadata: { browserSessionId: session.id },
        });
        const trustedProxies = this.configService.get('security.trustedProxies') ?? [];
        const secureOverride = this.configService.get('auth.dashboardSessionCookieSecure');
        const secure = (0, browser_session_util_1.isSecureCookieRequest)(req, trustedProxies, secureOverride);
        if (!secure &&
            !this.insecureCookieWarned &&
            secureOverride !== false &&
            process.env.DASHBOARD_SESSION_COOKIE_SECURE?.trim() !== 'false' &&
            (0, browser_session_util_1.rightmostHeaderEntry)(req.headers['x-forwarded-proto'])?.toLowerCase() === 'https') {
            this.insecureCookieWarned = true;
            this.logger.warn('A dashboard sign-in arrived through a proxy that forwards https, but the session cookie was issued ' +
                'without Secure because the proxy is not listed in TRUSTED_PROXIES. Add the proxy to TRUSTED_PROXIES, ' +
                'or set DASHBOARD_SESSION_COOKIE_SECURE=true.', { action: 'session_cookie_not_secure' });
        }
        res.setHeader('Set-Cookie', (0, browser_session_util_1.formatSessionSetCookie)(token, Math.floor(ttlMs / 1000), secure));
        res.setHeader('Cache-Control', 'no-store');
        return {
            valid: true,
            role: apiKey.role,
            engineType: this.engineFactory.getCurrentEngine(),
            scoped: (apiKey.allowedSessions?.length ?? 0) > 0,
            deniedPermissions: (0, api_key_permissions_1.enforcedDeniedCapabilities)(apiKey),
            apiKeyId: apiKey.id,
        };
    }
    getSession(apiKey, res) {
        if (!apiKey) {
            throw new common_1.UnauthorizedException('Session is required');
        }
        res.setHeader('Cache-Control', 'no-store');
        return {
            valid: true,
            role: apiKey.role,
            engineType: this.engineFactory.getCurrentEngine(),
            scoped: (apiKey.allowedSessions?.length ?? 0) > 0,
            deniedPermissions: (0, api_key_permissions_1.enforcedDeniedCapabilities)(apiKey),
            apiKeyId: apiKey.id,
        };
    }
    async deleteSession(req, res) {
        const trustedProxies = this.configService.get('security.trustedProxies') ?? [];
        const token = (0, browser_session_util_1.extractBrowserSessionCookie)(req.headers?.cookie);
        if (token) {
            (0, browser_session_util_1.assertBrowserCsrfSafe)(req, trustedProxies);
            await this.revokeAndAudit(req, token);
        }
        const secureOverride = this.configService.get('auth.dashboardSessionCookieSecure');
        const secure = (0, browser_session_util_1.isSecureCookieRequest)(req, trustedProxies, secureOverride);
        res.setHeader('Set-Cookie', (0, browser_session_util_1.formatSessionClearCookie)(secure));
        res.setHeader('Cache-Control', 'no-store');
        return { ok: true };
    }
};
exports.BrowserSessionController = BrowserSessionController;
__decorate([
    (0, common_1.Post)('session'),
    (0, auth_decorators_1.CapabilityAgnostic)(),
    (0, auth_decorators_1.HeaderAuthOnly)(),
    (0, common_1.HttpCode)(common_1.HttpStatus.OK),
    (0, swagger_1.ApiOperation)({ summary: 'Exchange an API key header for an HttpOnly browser session cookie' }),
    (0, swagger_1.ApiHeader)({ name: 'X-API-Key', description: 'API key to exchange for a browser session' }),
    (0, swagger_1.ApiResponse)({ status: 200, description: 'Browser session established', type: dto_1.BrowserSessionResponseDto }),
    (0, swagger_1.ApiResponse)({ status: 401, description: 'Invalid or missing API key header' }),
    (0, swagger_1.ApiResponse)({
        status: 403,
        description: 'The key is valid but refused here: its allowedIps exclude this client, or it is restricted to selected chats',
    }),
    __param(0, (0, auth_decorators_1.CurrentApiKey)()),
    __param(1, (0, common_1.Req)()),
    __param(2, (0, common_1.Res)({ passthrough: true })),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object, Object]),
    __metadata("design:returntype", Promise)
], BrowserSessionController.prototype, "createSession", null);
__decorate([
    (0, common_1.Get)('session'),
    (0, auth_decorators_1.SignedOutProbe)(),
    (0, auth_decorators_1.CapabilityAgnostic)(),
    (0, swagger_1.ApiOperation)({ summary: 'Validate the active browser session cookie or API key header' }),
    (0, swagger_1.ApiResponse)({ status: 200, description: 'Active session details', type: dto_1.BrowserSessionResponseDto }),
    (0, swagger_1.ApiResponse)({ status: 401, description: 'Missing, expired, or revoked session' }),
    (0, swagger_1.ApiResponse)({ status: 403, description: 'Session key refused by IP or chat restrictions' }),
    __param(0, (0, auth_decorators_1.CurrentApiKey)()),
    __param(1, (0, common_1.Res)({ passthrough: true })),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", dto_1.BrowserSessionResponseDto)
], BrowserSessionController.prototype, "getSession", null);
__decorate([
    (0, common_1.Delete)('session'),
    (0, auth_decorators_1.Public)(),
    (0, common_1.HttpCode)(common_1.HttpStatus.OK),
    (0, swagger_1.ApiOperation)({ summary: 'Revoke the current browser session and clear the session cookie' }),
    (0, swagger_1.ApiResponse)({ status: 200, description: 'Session cleared', type: dto_1.BrowserSessionLogoutResponseDto }),
    (0, swagger_1.ApiResponse)({ status: 403, description: 'CSRF check failed for a cookie-authenticated logout request' }),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Res)({ passthrough: true })),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Object]),
    __metadata("design:returntype", Promise)
], BrowserSessionController.prototype, "deleteSession", null);
exports.BrowserSessionController = BrowserSessionController = __decorate([
    (0, swagger_1.ApiTags)('auth'),
    (0, common_1.Controller)('auth'),
    __metadata("design:paramtypes", [browser_session_service_1.BrowserSessionService,
        engine_factory_1.EngineFactory,
        config_1.ConfigService,
        audit_service_1.AuditService,
        auth_service_1.AuthService])
], BrowserSessionController);
//# sourceMappingURL=browser-session.controller.js.map