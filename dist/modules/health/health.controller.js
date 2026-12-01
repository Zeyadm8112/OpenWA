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
exports.HealthController = void 0;
const common_1 = require("@nestjs/common");
const swagger_1 = require("@nestjs/swagger");
const health_response_dto_1 = require("./dto/health-response.dto");
const typeorm_1 = require("@nestjs/typeorm");
const typeorm_2 = require("typeorm");
const config_1 = require("@nestjs/config");
const auth_decorators_1 = require("../auth/decorators/auth.decorators");
const throttler_1 = require("@nestjs/throttler");
const shutdown_service_1 = require("../../common/services/shutdown.service");
const auth_service_1 = require("../auth/auth.service");
const browser_session_service_1 = require("../auth/browser-session.service");
const browser_session_util_1 = require("../auth/browser-session.util");
const audit_service_1 = require("../audit/audit.service");
const audit_log_entity_1 = require("../audit/entities/audit-log.entity");
const ws_rate_limit_1 = require("../events/ws-rate-limit");
const ip_1 = require("../../common/utils/ip");
const bearer_token_1 = require("../../common/security/bearer-token");
const logger_service_1 = require("../../common/services/logger.service");
const shared_connection_1 = require("../../common/utils/shared-connection");
const READINESS_PROBE_TIMEOUT_MS = 3000;
const READINESS_VERDICT_TTL_MS = 1000;
const { version: APP_VERSION } = require('../../../package.json');
let HealthController = class HealthController {
    mainDataSource;
    dataDataSource;
    shutdownService;
    authService;
    configService;
    auditService;
    browserSessionService;
    constructor(mainDataSource, dataDataSource, shutdownService, authService, configService, auditService, browserSessionService) {
        this.mainDataSource = mainDataSource;
        this.dataDataSource = dataDataSource;
        this.shutdownService = shutdownService;
        this.authService = authService;
        this.configService = configService;
        this.auditService = auditService;
        this.browserSessionService = browserSessionService;
        this.authFailureAuditLimiter = new ws_rate_limit_1.SlidingWindowLimiter(10, 60_000);
    }
    authFailureAuditLimiter;
    keyValidationLimiter = new ws_rate_limit_1.SlidingWindowLimiter(30, 60_000);
    logger = (0, logger_service_1.createLogger)('HealthController');
    keyStoreFailureLogLimiter = new ws_rate_limit_1.SlidingWindowLimiter(1, 60_000);
    verdict = null;
    pendingProbe = null;
    async check(req) {
        const body = {
            status: 'ok',
            timestamp: new Date().toISOString(),
        };
        if (await this.hasValidApiKey(req)) {
            body.version = APP_VERSION;
        }
        return body;
    }
    async hasValidApiKey(req) {
        const rawKey = (0, bearer_token_1.presentedApiKey)(req.headers);
        const cookieToken = rawKey === undefined ? (0, browser_session_util_1.extractBrowserSessionCookie)(req.headers?.cookie) : undefined;
        if (rawKey === undefined && !(cookieToken && this.browserSessionService))
            return false;
        const clientIp = (0, ip_1.resolveClientIp)(req, this.configService.get('security.trustedProxies') ?? []);
        const subject = (0, ip_1.limiterKeyForIp)(clientIp);
        const reservation = {};
        if (!this.keyValidationLimiter.allow(subject, reservation))
            return false;
        try {
            if (rawKey !== undefined) {
                await this.authService.validateApiKey(rawKey, clientIp);
            }
            else {
                await this.browserSessionService.validateSessionToken(cookieToken, clientIp);
            }
            this.keyValidationLimiter.refund(subject, reservation);
            return true;
        }
        catch (err) {
            if (!(err instanceof common_1.UnauthorizedException || err instanceof common_1.ForbiddenException)) {
                if (this.keyStoreFailureLogLimiter.allow('key-store')) {
                    this.logger.error('Health probe could not check the presented API key', err instanceof Error ? err.stack : String(err));
                }
                return false;
            }
            if (this.authFailureAuditLimiter.allow(subject)) {
                void this.auditService.logWarn(audit_log_entity_1.AuditAction.API_KEY_AUTH_FAILED, {
                    ipAddress: clientIp,
                    method: req.method,
                    path: req.path,
                    errorMessage: err instanceof Error ? err.message : String(err),
                });
            }
            return false;
        }
    }
    liveness() {
        return { status: 'ok' };
    }
    async readiness() {
        if (this.shutdownService.isShuttingDown()) {
            throw new common_1.ServiceUnavailableException({ status: 'error', details: { shutdown: { status: 'draining' } } });
        }
        const { main, data } = await this.probeDatabases();
        const details = {
            mainDatabase: { status: main },
            dataDatabase: { status: data },
        };
        if (main === 'down' || data === 'down') {
            throw new common_1.ServiceUnavailableException({ status: 'error', details });
        }
        return { status: 'ok', details };
    }
    probeDatabases() {
        const age = this.verdict ? Date.now() - this.verdict.at : -1;
        if (this.verdict && age >= 0 && age < READINESS_VERDICT_TTL_MS)
            return Promise.resolve(this.verdict);
        this.pendingProbe ??= Promise.all([
            this.probeDatabase(this.mainDataSource),
            this.probeDatabase(this.dataDataSource),
        ])
            .then(([main, data]) => (this.verdict = { main, data, at: Date.now() }))
            .finally(() => {
            this.pendingProbe = null;
        });
        return this.pendingProbe;
    }
    async probeDatabase(dataSource) {
        try {
            await this.withTimeout((0, shared_connection_1.selectOne)(dataSource), READINESS_PROBE_TIMEOUT_MS);
            return 'up';
        }
        catch {
            return 'down';
        }
    }
    async withTimeout(work, ms) {
        let timer;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('readiness probe timed out')), ms);
        });
        try {
            return await Promise.race([work, timeout]);
        }
        finally {
            if (timer)
                clearTimeout(timer);
        }
    }
};
exports.HealthController = HealthController;
__decorate([
    (0, common_1.Get)(),
    (0, swagger_1.ApiOperation)({ summary: 'Basic health check' }),
    (0, swagger_1.ApiResponse)({ status: 200, description: 'Application is healthy', type: health_response_dto_1.HealthCheckResponseDto }),
    __param(0, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], HealthController.prototype, "check", null);
__decorate([
    (0, common_1.Get)('live'),
    (0, swagger_1.ApiOperation)({ summary: 'Liveness probe for Kubernetes' }),
    (0, swagger_1.ApiResponse)({ status: 200, description: 'Application is alive', type: health_response_dto_1.LivenessResponseDto }),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", []),
    __metadata("design:returntype", Object)
], HealthController.prototype, "liveness", null);
__decorate([
    (0, common_1.Get)('ready'),
    (0, swagger_1.ApiOperation)({ summary: 'Readiness probe — verifies the auth/audit + data databases respond' }),
    (0, swagger_1.ApiResponse)({ status: 200, description: 'Application is ready to accept traffic', type: health_response_dto_1.ReadinessResponseDto }),
    (0, swagger_1.ApiResponse)({
        status: 503,
        description: 'A required dependency is down, or the node is draining for shutdown (details.shutdown.status = draining)',
        type: health_response_dto_1.ReadinessResponseDto,
    }),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", []),
    __metadata("design:returntype", Promise)
], HealthController.prototype, "readiness", null);
exports.HealthController = HealthController = __decorate([
    (0, swagger_1.ApiTags)('health'),
    (0, common_1.Controller)('health'),
    (0, auth_decorators_1.Public)(),
    (0, throttler_1.SkipThrottle)(),
    __param(0, (0, typeorm_1.InjectDataSource)('main')),
    __param(1, (0, typeorm_1.InjectDataSource)('data')),
    __param(6, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [typeorm_2.DataSource,
        typeorm_2.DataSource,
        shutdown_service_1.ShutdownService,
        auth_service_1.AuthService,
        config_1.ConfigService,
        audit_service_1.AuditService,
        browser_session_service_1.BrowserSessionService])
], HealthController);
//# sourceMappingURL=health.controller.js.map