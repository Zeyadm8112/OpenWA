"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_BROWSER_SESSION_TTL_MS = exports.MIN_BROWSER_SESSION_TTL_MS = exports.DEFAULT_BROWSER_SESSION_TTL_MS = exports.DASHBOARD_CSRF_HEADER_VALUE = exports.DASHBOARD_CSRF_HEADER = exports.BROWSER_SESSION_COOKIE_NAME = void 0;
exports.resolveBrowserSessionTtlMs = resolveBrowserSessionTtlMs;
exports.hashBrowserSessionToken = hashBrowserSessionToken;
exports.firstHeaderValue = firstHeaderValue;
exports.extractBrowserSessionCookie = extractBrowserSessionCookie;
exports.isCookieAuthDisallowedPath = isCookieAuthDisallowedPath;
exports.rightmostHeaderEntry = rightmostHeaderEntry;
exports.resolveEffectiveHost = resolveEffectiveHost;
exports.isHttpsTransportRequest = isHttpsTransportRequest;
exports.isSecureCookieRequest = isSecureCookieRequest;
exports.formatSessionSetCookie = formatSessionSetCookie;
exports.formatSessionClearCookie = formatSessionClearCookie;
exports.isExplicitCorsOrigin = isExplicitCorsOrigin;
exports.isAllowedBrowserOrigin = isAllowedBrowserOrigin;
exports.isAllowedBrowserWsHandshake = isAllowedBrowserWsHandshake;
exports.assertBrowserCsrfSafe = assertBrowserCsrfSafe;
const common_1 = require("@nestjs/common");
const api_key_hash_1 = require("./api-key-hash");
const bootstrap_security_1 = require("../../config/bootstrap-security");
const ip_1 = require("../../common/utils/ip");
exports.BROWSER_SESSION_COOKIE_NAME = 'openwa_session';
exports.DASHBOARD_CSRF_HEADER = 'x-requested-with';
exports.DASHBOARD_CSRF_HEADER_VALUE = 'OpenWA-Dashboard';
exports.DEFAULT_BROWSER_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
exports.MIN_BROWSER_SESSION_TTL_MS = 5 * 60 * 1000;
exports.MAX_BROWSER_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
function resolveBrowserSessionTtlMs(rawEnv) {
    const trimmed = rawEnv?.trim();
    if (!trimmed || !/^\d+$/.test(trimmed))
        return exports.DEFAULT_BROWSER_SESSION_TTL_MS;
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(parsed) || parsed <= 0)
        return exports.DEFAULT_BROWSER_SESSION_TTL_MS;
    return Math.min(exports.MAX_BROWSER_SESSION_TTL_MS, Math.max(exports.MIN_BROWSER_SESSION_TTL_MS, parsed));
}
function hashBrowserSessionToken(rawToken, pepper) {
    return (0, api_key_hash_1.hashApiKey)(rawToken, pepper);
}
function firstHeaderValue(value) {
    if (Array.isArray(value))
        return value[0]?.trim();
    return typeof value === 'string' ? value.trim() : undefined;
}
function extractBrowserSessionCookie(cookieHeader) {
    const header = Array.isArray(cookieHeader) ? cookieHeader.join('; ') : cookieHeader;
    if (!header)
        return undefined;
    for (const part of header.split(';')) {
        const eq = part.indexOf('=');
        if (eq === -1)
            continue;
        const name = part.slice(0, eq).trim();
        if (name !== exports.BROWSER_SESSION_COOKIE_NAME)
            continue;
        let value = part.slice(eq + 1).trim();
        if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
            value = value.slice(1, -1);
        }
        try {
            value = decodeURIComponent(value);
        }
        catch {
        }
        return value.length > 0 ? value : undefined;
    }
    return undefined;
}
function isCookieAuthDisallowedPath(rawPath) {
    if (!rawPath)
        return false;
    let normalized = rawPath.split('?')[0];
    try {
        normalized = decodeURIComponent(normalized);
    }
    catch {
    }
    normalized = normalized.replace(/\/+/g, '/').toLowerCase();
    return (normalized === '/mcp' ||
        normalized.startsWith('/mcp/') ||
        normalized === '/api/metrics' ||
        normalized.startsWith('/api/metrics/') ||
        normalized === '/api/admin/queues' ||
        normalized.startsWith('/api/admin/queues/'));
}
function isTrustedProxyPeer(req, trustedProxies) {
    if (!trustedProxies.length)
        return false;
    const socketIp = (0, ip_1.normalizeIp)(req.socket?.remoteAddress || req.ip || '');
    return trustedProxies.some(proxy => (0, ip_1.ipMatches)(socketIp, proxy));
}
function rightmostHeaderEntry(value) {
    const parts = (Array.isArray(value) ? value : value !== undefined ? [value] : [])
        .flatMap(entry => entry.split(','))
        .map(entry => entry.trim())
        .filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1] : undefined;
}
function normalizeHostForProtocol(rawHost, protocol) {
    const trimmed = rawHost?.trim();
    if (!trimmed || /[\s/@?#]/.test(trimmed))
        return null;
    try {
        const parsed = new URL(`${protocol}//${trimmed}`);
        if (parsed.pathname !== '/' || parsed.search || parsed.hash || parsed.username || parsed.password) {
            return null;
        }
        return parsed.host;
    }
    catch {
        return null;
    }
}
function resolveEffectiveHost(req, trustedProxies) {
    if (isTrustedProxyPeer(req, trustedProxies)) {
        const forwardedHost = rightmostHeaderEntry(req.headers['x-forwarded-host']);
        if (forwardedHost && normalizeHostForProtocol(forwardedHost, 'https:')) {
            return forwardedHost;
        }
    }
    return firstHeaderValue(req.headers.host);
}
function isHttpsTransportRequest(req, trustedProxies) {
    if (req.secure)
        return true;
    if (!isTrustedProxyPeer(req, trustedProxies))
        return false;
    return rightmostHeaderEntry(req.headers['x-forwarded-proto'])?.toLowerCase() === 'https';
}
function isSecureCookieRequest(req, trustedProxies, secureOverride) {
    if (typeof secureOverride === 'boolean')
        return secureOverride;
    const override = process.env.DASHBOARD_SESSION_COOKIE_SECURE?.trim();
    if (override === 'true')
        return true;
    if (override === 'false')
        return false;
    return isHttpsTransportRequest(req, trustedProxies);
}
function formatSessionSetCookie(token, maxAgeSeconds, secure) {
    const maxAge = Math.max(0, Math.floor(maxAgeSeconds));
    return `${exports.BROWSER_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
function formatSessionClearCookie(secure) {
    return `${exports.BROWSER_SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure ? '; Secure' : ''}`;
}
function parseHttpOrigin(origin) {
    if (!origin)
        return null;
    try {
        const parsed = new URL(origin);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null;
    }
    catch {
        return null;
    }
}
function isExplicitCorsOrigin(origin, corsOriginsEnv, nodeEnv) {
    const parsed = parseHttpOrigin(origin);
    if (!parsed)
        return false;
    const policy = (0, bootstrap_security_1.resolveCorsPolicy)(corsOriginsEnv, nodeEnv);
    return !policy.allowAnyOrigin && policy.origins.includes(parsed.origin);
}
function isAllowedBrowserOrigin(origin, hostHeader, corsOriginsEnv, nodeEnv, requireOrigin = false, expectedProtocol) {
    if (!origin)
        return !requireOrigin;
    const parsed = parseHttpOrigin(origin);
    if (!parsed)
        return false;
    const parsedProtocol = parsed.protocol;
    if (!expectedProtocol || parsedProtocol === expectedProtocol) {
        const normalizedHost = normalizeHostForProtocol(hostHeader, expectedProtocol ?? parsedProtocol);
        if (normalizedHost && parsed.host === normalizedHost) {
            return true;
        }
    }
    return isExplicitCorsOrigin(parsed.origin, corsOriginsEnv, nodeEnv);
}
function extractRefererOrigin(referer) {
    return parseHttpOrigin(referer)?.origin;
}
function isAllowedBrowserWsHandshake(req, trustedProxies, corsOriginsEnv, nodeEnv) {
    const origin = firstHeaderValue(req.headers?.origin);
    const secFetchSite = firstHeaderValue(req.headers?.['sec-fetch-site'])?.toLowerCase();
    const referer = firstHeaderValue(req.headers?.referer);
    const effectiveHost = resolveEffectiveHost(req, trustedProxies);
    const expectedProtocol = isHttpsTransportRequest(req, trustedProxies) ? 'https:' : undefined;
    if (secFetchSite && secFetchSite !== 'same-origin') {
        return isExplicitCorsOrigin(origin, corsOriginsEnv, nodeEnv);
    }
    if (origin !== undefined) {
        return isAllowedBrowserOrigin(origin, effectiveHost, corsOriginsEnv, nodeEnv, true, expectedProtocol);
    }
    if (secFetchSite === 'same-origin') {
        if (referer !== undefined) {
            return isAllowedBrowserOrigin(extractRefererOrigin(referer), effectiveHost, corsOriginsEnv, nodeEnv, true, expectedProtocol);
        }
        return true;
    }
    if (referer !== undefined) {
        return isAllowedBrowserOrigin(extractRefererOrigin(referer), effectiveHost, corsOriginsEnv, nodeEnv, true, expectedProtocol);
    }
    return false;
}
const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
function assertBrowserCsrfSafe(req, trustedProxies) {
    const method = (req.method ?? 'GET').toUpperCase();
    if (SAFE_HTTP_METHODS.has(method))
        return;
    const requestedWith = firstHeaderValue(req.headers?.[exports.DASHBOARD_CSRF_HEADER]);
    if (requestedWith !== exports.DASHBOARD_CSRF_HEADER_VALUE) {
        throw new common_1.ForbiddenException('Missing or invalid X-Requested-With header');
    }
    const origin = firstHeaderValue(req.headers?.origin);
    const effectiveHost = resolveEffectiveHost(req, trustedProxies);
    const expectedProtocol = isHttpsTransportRequest(req, trustedProxies) ? 'https:' : undefined;
    const secFetchSite = firstHeaderValue(req.headers?.['sec-fetch-site'])?.toLowerCase();
    if (secFetchSite && secFetchSite !== 'same-origin') {
        if (!isExplicitCorsOrigin(origin, process.env.CORS_ORIGINS, process.env.NODE_ENV)) {
            throw new common_1.ForbiddenException('Cross-site cookie request rejected');
        }
    }
    if (origin !== undefined) {
        if (!isAllowedBrowserOrigin(origin, effectiveHost, process.env.CORS_ORIGINS, process.env.NODE_ENV, true, expectedProtocol)) {
            throw new common_1.ForbiddenException('Request origin is not allowed');
        }
    }
}
//# sourceMappingURL=browser-session.util.js.map