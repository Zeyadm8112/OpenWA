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
exports.SessionProxyInterceptor = exports.FORWARD_BUFFER_LIMIT_BYTES = exports.FORWARDED_HEADER = void 0;
exports.forwardTarget = forwardTarget;
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const core_1 = require("@nestjs/core");
const typeorm_1 = require("@nestjs/typeorm");
const typeorm_2 = require("typeorm");
const rxjs_1 = require("rxjs");
const promises_1 = require("node:stream/promises");
const session_entity_1 = require("./entities/session.entity");
const session_ownership_service_1 = require("./session-ownership.service");
const auth_decorators_1 = require("../auth/decorators/auth.decorators");
const browser_session_util_1 = require("../auth/browser-session.util");
const bearer_token_1 = require("../../common/security/bearer-token");
const inter_node_proxy_auth_1 = require("../../common/security/inter-node-proxy-auth");
const logger_service_1 = require("../../common/services/logger.service");
const request_context_1 = require("../../common/services/request-context");
const db_errors_1 = require("../../common/utils/db-errors");
const ip_1 = require("../../common/utils/ip");
const body_width_1 = require("../../common/validation/body-width");
const FORWARDED_REQUEST_HEADERS = ['x-api-key', 'authorization', 'accept', 'idempotency-key'];
const RELAYED_RESPONSE_HEADERS = [
    'content-type',
    'content-disposition',
    'x-content-type-options',
    'idempotent-replayed',
    'retry-after',
    'retry-after-short',
    'retry-after-medium',
    'retry-after-long',
    'x-ratelimit-limit-short',
    'x-ratelimit-remaining-short',
    'x-ratelimit-reset-short',
    'x-ratelimit-limit-medium',
    'x-ratelimit-remaining-medium',
    'x-ratelimit-reset-medium',
    'x-ratelimit-limit-long',
    'x-ratelimit-remaining-long',
    'x-ratelimit-reset-long',
];
const NOT_DISPATCHED_CODES = new Set([
    'ECONNREFUSED',
    'ENOTFOUND',
    'EAI_AGAIN',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'UND_ERR_CONNECT_TIMEOUT',
]);
exports.FORWARDED_HEADER = inter_node_proxy_auth_1.FORWARDED_HOP_HEADER;
exports.FORWARD_BUFFER_LIMIT_BYTES = 4 * 1024 * 1024;
async function* relayBody(reader, held) {
    try {
        for (let chunk = held.shift(); chunk; chunk = held.shift())
            yield chunk;
        for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read())
            yield chunk.value;
    }
    finally {
        await reader.cancel().catch(() => undefined);
    }
}
const MAX_TIMER_MS = 2 ** 31 - 1;
const CLIENT_REQUEST_ID_PATTERN = /^[A-Za-z0-9-]{1,128}$/;
function mediaTypeOf(contentType) {
    return contentType?.split(';', 1)[0].trim().toLowerCase();
}
function appendFormValue(params, key, value) {
    if (value === undefined)
        return;
    if (value === null) {
        params.append(key, '');
        return;
    }
    if (Array.isArray(value)) {
        const allPrimitive = value.every(item => item === null || item === undefined || typeof item !== 'object');
        value.forEach((item, index) => appendFormValue(params, allPrimitive ? `${key}[]` : `${key}[${index}]`, item));
        return;
    }
    if (typeof value === 'object') {
        for (const [childKey, childValue] of Object.entries(value)) {
            appendFormValue(params, `${key}[${childKey}]`, childValue);
        }
        return;
    }
    if (typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean' ||
        typeof value === 'bigint') {
        params.append(key, String(value));
    }
}
function serializeFormBody(body) {
    if (typeof body === 'string')
        return body;
    if (body === null || typeof body !== 'object')
        return '';
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(body)) {
        appendFormValue(params, key, value);
    }
    return params.toString();
}
function prepareForwardPayload(request) {
    if (['GET', 'HEAD'].includes(request.method))
        return {};
    if (request.body !== undefined) {
        const exceeded = (0, body_width_1.exceededBodyWidth)(request.body);
        if (exceeded) {
            throw new common_1.BadRequestException(body_width_1.BODY_WIDTH_MESSAGES[exceeded]);
        }
    }
    const rawContentType = typeof request.headers['content-type'] === 'string' ? request.headers['content-type'] : undefined;
    const rawBody = request.rawBody;
    if (Buffer.isBuffer(rawBody) && rawBody.length > 0) {
        return {
            body: rawBody,
            contentType: rawContentType,
        };
    }
    if (request.method === 'DELETE') {
        if ((Buffer.isBuffer(rawBody) && rawBody.length === 0) || request.body === undefined || request.body === '') {
            return {};
        }
        const rawContentLength = request.headers['content-length'];
        const contentLength = rawContentLength !== undefined ? Number(rawContentLength) : Number.NaN;
        const hasTransferEncoding = Boolean(request.headers['transfer-encoding']);
        const explicitlyEmptyLength = !hasTransferEncoding && Number.isFinite(contentLength) && contentLength === 0;
        const hasExplicitBodyHeader = !explicitlyEmptyLength &&
            (Boolean(rawContentType) || (Number.isFinite(contentLength) && contentLength > 0) || hasTransferEncoding);
        const isEmptyDefaultObject = request.body !== null &&
            typeof request.body === 'object' &&
            !Array.isArray(request.body) &&
            Object.keys(request.body).length === 0;
        if (isEmptyDefaultObject && !hasExplicitBodyHeader) {
            return {};
        }
    }
    const mediaType = mediaTypeOf(rawContentType);
    if (!Buffer.isBuffer(rawBody) &&
        (request.method === 'POST' || request.method === 'PUT' || request.method === 'PATCH')) {
        const rawContentLength = request.headers['content-length'];
        const contentLength = rawContentLength !== undefined ? Number(rawContentLength) : Number.NaN;
        const hasTransferEncoding = Boolean(request.headers['transfer-encoding']);
        const hasUnreadBodyHeaders = (Number.isFinite(contentLength) && contentLength > 0) || hasTransferEncoding;
        const parsedSupportedType = mediaType === 'application/json' || mediaType === 'application/x-www-form-urlencoded';
        if (hasUnreadBodyHeaders && (request.body === undefined || !parsedSupportedType)) {
            throw new common_1.BadRequestException('The request body was not read: send it as application/json or application/x-www-form-urlencoded, or send no body');
        }
    }
    if (mediaType === 'application/x-www-form-urlencoded') {
        return {
            body: serializeFormBody(request.body),
            contentType: 'application/x-www-form-urlencoded; charset=utf-8',
        };
    }
    return {
        body: JSON.stringify(request.body ?? {}),
        contentType: 'application/json; charset=utf-8',
    };
}
function forwardTarget(originalUrl, ownerNodeUrl) {
    const base = new URL(ownerNodeUrl);
    const requested = new URL(originalUrl, base);
    const target = new URL(base.toString());
    target.pathname = base.pathname.replace(/\/$/, '') + requested.pathname;
    target.search = requested.search;
    return target.toString();
}
let SessionProxyInterceptor = class SessionProxyInterceptor {
    reflector;
    sessions;
    ownership;
    configService;
    logger = (0, logger_service_1.createLogger)('SessionProxyInterceptor');
    constructor(reflector, sessions, ownership, configService) {
        this.reflector = reflector;
        this.sessions = sessions;
        this.ownership = ownership;
        this.configService = configService;
    }
    async intercept(context, next) {
        if (context.getType() !== 'http' || !this.ownership)
            return next.handle();
        if (!this.ownership.nodeUrl)
            return next.handle();
        const request = context.switchToHttp().getRequest();
        const sessionId = this.sessionIdOf(context, request);
        if (!sessionId || sessionId.includes('\0'))
            return next.handle();
        const usesOwnershipLookup = typeof this.ownership.findLiveOwner === 'function';
        let owner;
        try {
            owner = usesOwnershipLookup
                ? await this.ownership.findLiveOwner(sessionId)
                : await this.sessions.findOne({
                    where: { id: sessionId },
                    select: { id: true, nodeId: true, nodeUrl: true, leaseExpiresAt: true },
                });
        }
        catch (error) {
            if (!(0, db_errors_1.isTransientDbError)(error))
                throw error;
            this.logger.warn('Could not look up the owner of a session; nothing was routed or run', {
                sessionId,
                action: 'session_owner_lookup_failed',
                error: error instanceof Error ? error.message : String(error),
            });
            throw new common_1.ServiceUnavailableException(`Session ${sessionId} could not be routed; nothing was done, retry`);
        }
        if (!owner?.nodeId || owner.nodeId === this.ownership.nodeId)
            return next.handle();
        if (!usesOwnershipLookup) {
            const leaseLive = owner.leaseExpiresAt != null && owner.leaseExpiresAt > new Date();
            if (!leaseLive)
                return next.handle();
        }
        if (request.headers[exports.FORWARDED_HEADER]) {
            throw new common_1.ConflictException(`Session ${sessionId} is running on another node`);
        }
        if (!owner.nodeUrl)
            return next.handle();
        const isCookieAuthenticated = !(0, bearer_token_1.presentedApiKey)(request.headers) &&
            Boolean(request.browserSessionId ||
                (0, browser_session_util_1.extractBrowserSessionCookie)(request.headers.cookie));
        if (isCookieAuthenticated) {
            throw new common_1.ConflictException(`Session ${sessionId} is running on another node; browser sessions are node-local, so connect directly to that node or authenticate with an API key header.`);
        }
        await this.forward(request, context.switchToHttp().getResponse(), owner.nodeId, owner.nodeUrl);
        return (0, rxjs_1.of)(undefined);
    }
    sessionIdOf(context, request) {
        const params = (request.params ?? {});
        if (params.sessionId)
            return params.sessionId;
        const sessionScoped = this.reflector.getAllAndOverride(auth_decorators_1.SESSION_SCOPED_KEY, [
            context.getHandler(),
            context.getClass(),
        ]);
        return sessionScoped ? params.id : undefined;
    }
    async forward(request, response, ownerNodeId, ownerNodeUrl) {
        const timeoutMs = this.configService?.get('session.proxyTimeoutMs', 60_000) ?? 60_000;
        const payload = prepareForwardPayload(request);
        const nodeId = this.ownership?.nodeId ?? '1';
        const rawProxySecret = this.configService?.get('session.proxySecret');
        const proxySecret = typeof rawProxySecret === 'string' && rawProxySecret.trim().length > 0 ? rawProxySecret.trim() : undefined;
        const headers = { [exports.FORWARDED_HEADER]: nodeId };
        for (const name of FORWARDED_REQUEST_HEADERS) {
            const value = request.headers[name];
            if (typeof value === 'string')
                headers[name] = value;
        }
        const rawHeaderRequestId = typeof request.headers['x-request-id'] === 'string' ? request.headers['x-request-id'] : undefined;
        const headerRequestId = rawHeaderRequestId && CLIENT_REQUEST_ID_PATTERN.test(rawHeaderRequestId) ? rawHeaderRequestId : undefined;
        const requestId = (0, request_context_1.getRequestId)() ?? headerRequestId;
        if (requestId)
            headers['x-request-id'] = requestId;
        if (payload.contentType)
            headers['content-type'] = payload.contentType;
        const inbound = request.headers['x-forwarded-for'];
        const inboundChain = Array.isArray(inbound) ? inbound.join(', ') : inbound;
        const observedPeer = (0, ip_1.normalizeIp)(request.socket?.remoteAddress || request.ip || '');
        if (observedPeer) {
            headers['x-forwarded-for'] = inboundChain ? `${inboundChain}, ${observedPeer}` : observedPeer;
        }
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(new DOMException(`No answer within ${timeoutMs}ms`, 'TimeoutError')), Math.min(timeoutMs, MAX_TIMER_MS));
        let target;
        try {
            const rawPath = request.originalUrl || request.url || '/';
            const ownerBase = new URL(ownerNodeUrl);
            const requested = new URL(rawPath, ownerBase);
            target = forwardTarget(rawPath, ownerNodeUrl);
            if (proxySecret) {
                Object.assign(headers, (0, inter_node_proxy_auth_1.signForwardedHop)({
                    secret: proxySecret,
                    nodeId,
                    method: request.method,
                    path: `${requested.pathname}${requested.search}`,
                }));
            }
            const upstream = await fetch(target, {
                method: request.method,
                headers,
                body: payload.body,
                signal: abort.signal,
                redirect: 'manual',
            });
            const reader = upstream.body?.getReader();
            const held = [];
            let heldBytes = 0;
            let ended = !reader;
            while (reader && !ended && heldBytes <= exports.FORWARD_BUFFER_LIMIT_BYTES) {
                const chunk = await reader.read();
                if (chunk.done) {
                    ended = true;
                }
                else {
                    held.push(chunk.value);
                    heldBytes += chunk.value.byteLength;
                }
            }
            response.status(upstream.status);
            for (const name of RELAYED_RESPONSE_HEADERS) {
                const value = upstream.headers.get(name);
                if (value)
                    response.setHeader(name, value);
            }
            response.setHeader('x-openwa-served-by', ownerNodeId);
            if (ended || !reader) {
                const body = Buffer.concat(held);
                if (body.length > 0)
                    response.send(body);
                else
                    response.end();
                return;
            }
            clearTimeout(timer);
            if (response.destroyed) {
                await reader.cancel().catch(() => undefined);
                return;
            }
            const length = upstream.headers.get('content-length');
            if (length && !upstream.headers.has('content-encoding'))
                response.setHeader('content-length', length);
            response.once('close', () => abort.abort());
            await (0, promises_1.pipeline)(relayBody(reader, held), response);
        }
        catch (error) {
            const failure = (error ?? {});
            const code = failure.cause?.code;
            if (response.headersSent) {
                if (!abort.signal.aborted && failure.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
                    this.logger.warn(`Forwarding to session owner '${ownerNodeId}' broke after the answer began`, {
                        ownerNodeUrl,
                        error: error instanceof Error ? error.message : String(error),
                        cause: code,
                    });
                }
                response.destroy();
                return;
            }
            this.logger.warn(`Forwarding to session owner '${ownerNodeId}' failed`, {
                ownerNodeUrl,
                error: error instanceof Error ? error.message : String(error),
                cause: code,
            });
            if (target === undefined || (typeof code === 'string' && NOT_DISPATCHED_CODES.has(code))) {
                response.status(503).json({
                    statusCode: 503,
                    message: `this session is hosted on node '${ownerNodeId}', which could not be reached from this node — ` +
                        'check the owner node and its NODE_URL',
                    error: 'Service Unavailable',
                });
                return;
            }
            const timedOut = failure.name === 'TimeoutError' || failure.name === 'AbortError';
            const status = timedOut ? 504 : 502;
            response.status(status).json({
                statusCode: status,
                message: timedOut
                    ? `node '${ownerNodeId}', which hosts this session, did not answer within ${timeoutMs}ms; ` +
                        'the request may still have been carried out there'
                    : `forwarding to node '${ownerNodeId}', which hosts this session, failed, possibly after the request ` +
                        'was sent; it may have been carried out there, check the owner node and its NODE_URL',
                error: timedOut ? 'Gateway Timeout' : 'Bad Gateway',
            });
        }
        finally {
            clearTimeout(timer);
        }
    }
};
exports.SessionProxyInterceptor = SessionProxyInterceptor;
exports.SessionProxyInterceptor = SessionProxyInterceptor = __decorate([
    (0, common_1.Injectable)(),
    __param(1, (0, typeorm_1.InjectRepository)(session_entity_1.Session, 'data')),
    __param(2, (0, common_1.Optional)()),
    __param(3, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [core_1.Reflector,
        typeorm_2.Repository,
        session_ownership_service_1.SessionOwnershipService,
        config_1.ConfigService])
], SessionProxyInterceptor);
//# sourceMappingURL=session-proxy.interceptor.js.map