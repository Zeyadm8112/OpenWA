"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_FORWARDED_HOP_MAX_SKEW_MS = exports.FORWARDED_HOP_SIG_HEADER = exports.FORWARDED_HOP_TS_HEADER = exports.FORWARDED_HOP_HEADER = void 0;
exports.signForwardedHop = signForwardedHop;
exports.verifyForwardedHop = verifyForwardedHop;
const node_crypto_1 = require("node:crypto");
exports.FORWARDED_HOP_HEADER = 'x-openwa-forwarded';
exports.FORWARDED_HOP_TS_HEADER = 'x-openwa-forwarded-ts';
exports.FORWARDED_HOP_SIG_HEADER = 'x-openwa-forwarded-sig';
exports.DEFAULT_FORWARDED_HOP_MAX_SKEW_MS = 30_000;
const INTEGER_MS_PATTERN = /^\d+$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const FORBIDDEN_FIELD_CHARS = /[\r\n\0]/;
function buildSignaturePayload(ts, nodeId, method, path) {
    return [ts, nodeId, method.toUpperCase(), path].map(part => `${Buffer.byteLength(part, 'utf8')}:${part}`).join('\n');
}
function hasForbiddenFieldChars(value) {
    return FORBIDDEN_FIELD_CHARS.test(value);
}
function readSingleHeader(headers, targetName) {
    let found;
    let seenCount = 0;
    for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() !== targetName)
            continue;
        seenCount++;
        if (seenCount > 1 || typeof value !== 'string' || value.length === 0) {
            return undefined;
        }
        found = value;
    }
    return found;
}
function signForwardedHop(input) {
    const { secret, nodeId, method, path } = input;
    if (!secret || secret.trim().length === 0) {
        throw new Error('Cannot sign forwarded hop without a non-empty secret');
    }
    if (!nodeId || nodeId.trim().length === 0) {
        throw new Error('Cannot sign forwarded hop without a non-empty nodeId');
    }
    if (!method || method.trim().length === 0 || !path || path.trim().length === 0) {
        throw new Error('Cannot sign forwarded hop without a non-empty method and path');
    }
    if (hasForbiddenFieldChars(nodeId) || hasForbiddenFieldChars(method) || hasForbiddenFieldChars(path)) {
        throw new Error('Cannot sign forwarded hop with control characters in nodeId, method, or path');
    }
    const now = input.nowMs ?? Date.now();
    if (!Number.isFinite(now) || now < 0) {
        throw new Error('Cannot sign forwarded hop with an invalid timestamp');
    }
    const ts = String(Math.trunc(now));
    const sig = (0, node_crypto_1.createHmac)('sha256', secret)
        .update(buildSignaturePayload(ts, nodeId, method, path))
        .digest('hex');
    return {
        [exports.FORWARDED_HOP_HEADER]: nodeId,
        [exports.FORWARDED_HOP_TS_HEADER]: ts,
        [exports.FORWARDED_HOP_SIG_HEADER]: sig,
    };
}
function verifyForwardedHop(input) {
    const { secret, headers, method, path } = input;
    if (!secret || secret.trim().length === 0)
        return false;
    if (!headers || !method || method.trim().length === 0 || !path || path.trim().length === 0)
        return false;
    const nodeId = readSingleHeader(headers, exports.FORWARDED_HOP_HEADER);
    const tsRaw = readSingleHeader(headers, exports.FORWARDED_HOP_TS_HEADER);
    const sigRaw = readSingleHeader(headers, exports.FORWARDED_HOP_SIG_HEADER);
    if (!nodeId || nodeId.trim().length === 0 || !tsRaw || !sigRaw)
        return false;
    if (hasForbiddenFieldChars(nodeId) || hasForbiddenFieldChars(method) || hasForbiddenFieldChars(path))
        return false;
    if (!INTEGER_MS_PATTERN.test(tsRaw))
        return false;
    const ts = Number(tsRaw);
    if (!Number.isSafeInteger(ts))
        return false;
    const now = input.nowMs ?? Date.now();
    const maxSkewMs = input.maxSkewMs ?? exports.DEFAULT_FORWARDED_HOP_MAX_SKEW_MS;
    if (!Number.isFinite(now) || !Number.isFinite(maxSkewMs) || maxSkewMs < 0)
        return false;
    if (Math.abs(now - ts) > maxSkewMs)
        return false;
    if (!SHA256_HEX_PATTERN.test(sigRaw))
        return false;
    const expected = (0, node_crypto_1.createHmac)('sha256', secret)
        .update(buildSignaturePayload(tsRaw, nodeId, method, path))
        .digest();
    const actual = Buffer.from(sigRaw, 'hex');
    if (actual.length !== expected.length)
        return false;
    return (0, node_crypto_1.timingSafeEqual)(actual, expected);
}
//# sourceMappingURL=inter-node-proxy-auth.js.map