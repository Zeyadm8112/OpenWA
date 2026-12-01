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
exports.ProxyAwareThrottlerGuard = void 0;
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const core_1 = require("@nestjs/core");
const throttler_1 = require("@nestjs/throttler");
const ip_1 = require("../utils/ip");
const logger_service_1 = require("../services/logger.service");
const inter_node_proxy_auth_1 = require("./inter-node-proxy-auth");
const logger = (0, logger_service_1.createLogger)('ProxyAwareThrottlerGuard');
const LIBRARY_DEFAULT_SKIP_KEY = 'THROTTLER:SKIPdefault';
let ProxyAwareThrottlerGuard = class ProxyAwareThrottlerGuard extends throttler_1.ThrottlerGuard {
    configService;
    warnedSharedProxyBucket = false;
    constructor(options, storageService, reflector, configService) {
        super(options, storageService, reflector);
        this.configService = configService;
    }
    resolveProxySecret() {
        const raw = this.configService
            ? this.configService.get('session.proxySecret')
            : process.env.SESSION_PROXY_SECRET;
        return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : undefined;
    }
    getTracker(req) {
        const trustedProxies = (0, ip_1.parseTrustedProxies)(process.env.TRUSTED_PROXIES);
        if (trustedProxies.length === 0 && !this.warnedSharedProxyBucket) {
            const headers = (req.headers ?? {});
            if (headers['x-forwarded-for'] !== undefined) {
                this.warnedSharedProxyBucket = true;
                logger.warn('X-Forwarded-For is present but TRUSTED_PROXIES is empty: every client shares one ' +
                    'rate-limit bucket keyed on the proxy address (and per-key IP allowlists see the proxy ' +
                    'too). Set TRUSTED_PROXIES to the proxy address/subnet to key limits per client.');
            }
        }
        const clientIp = (0, ip_1.resolveClientIp)(req, trustedProxies);
        return Promise.resolve((0, throttler_1.normalizeIp)(clientIp, this.ipv6SubnetPrefix));
    }
    shouldSkip(context) {
        const skip = this.reflector.getAllAndOverride(LIBRARY_DEFAULT_SKIP_KEY, [
            context.getHandler(),
            context.getClass(),
        ]);
        if (skip === true)
            return Promise.resolve(true);
        const secret = this.resolveProxySecret();
        if (!secret)
            return Promise.resolve(false);
        if (typeof context.getType === 'function' && context.getType() !== 'http') {
            return Promise.resolve(false);
        }
        const http = typeof context.switchToHttp === 'function' ? context.switchToHttp() : undefined;
        const req = http?.getRequest();
        if (!req || typeof req.method !== 'string')
            return Promise.resolve(false);
        const path = typeof req.originalUrl === 'string' && req.originalUrl.length > 0
            ? req.originalUrl
            : typeof req.url === 'string'
                ? req.url
                : '';
        return Promise.resolve((0, inter_node_proxy_auth_1.verifyForwardedHop)({
            secret,
            headers: req.headers,
            method: req.method,
            path,
        }));
    }
    async throwThrottlingException(context, throttlerLimitDetail) {
        if (this.commonOptions.setHeaders ?? true) {
            const { res } = this.getRequestResponse(context);
            res.header('Retry-After', String(throttlerLimitDetail.timeToBlockExpire));
        }
        await super.throwThrottlingException(context, throttlerLimitDetail);
    }
};
exports.ProxyAwareThrottlerGuard = ProxyAwareThrottlerGuard;
exports.ProxyAwareThrottlerGuard = ProxyAwareThrottlerGuard = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, throttler_1.InjectThrottlerOptions)()),
    __param(1, (0, throttler_1.InjectThrottlerStorage)()),
    __param(3, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [Object, Object, core_1.Reflector,
        config_1.ConfigService])
], ProxyAwareThrottlerGuard);
//# sourceMappingURL=proxy-aware-throttler.guard.js.map