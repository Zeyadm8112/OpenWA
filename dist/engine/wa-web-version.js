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
exports.MAX_WEB_VERSION_HTML_BYTES = exports.PINNED_HTML_TIMEOUT_MS = exports.WEB_VERSION_SETTLE_MS = exports.WA_VERSION_REGISTRY_URL = void 0;
exports.getVerifiedPinnedHtml = getVerifiedPinnedHtml;
exports.webVersionPinConfigError = webVersionPinConfigError;
exports.__resetWebVersionCache = __resetWebVersionCache;
exports.pickSettledWebVersion = pickSettledWebVersion;
exports.resolveCurrentWebVersion = resolveCurrentWebVersion;
exports.resolveWebVersionPin = resolveWebVersionPin;
exports.getEffectiveWebVersionInfo = getEffectiveWebVersionInfo;
const crypto_1 = require("crypto");
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const logger_service_1 = require("../common/services/logger.service");
const logger = (0, logger_service_1.createLogger)('WebVersion');
exports.WA_VERSION_REGISTRY_URL = 'https://raw.githubusercontent.com/wppconnect-team/wa-version/main/versions.json';
const DEFAULT_REMOTE_TEMPLATE = 'https://raw.githubusercontent.com/wppconnect-team/wa-version/main/html/{version}.html';
const FAILURE_BACKOFF_MS = 60_000;
exports.WEB_VERSION_SETTLE_MS = 12 * 60 * 60 * 1000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
let cachedCurrentVersion;
let cachedAt = 0;
let inFlight = null;
let lastFailureAt = 0;
let cachedCandidates = [];
let warnedRemoteTrust = false;
exports.PINNED_HTML_TIMEOUT_MS = 10_000;
exports.MAX_WEB_VERSION_HTML_BYTES = 16 * 1024 * 1024;
const PINNED_HTML_MIN_LENGTH = 1024;
const PINNED_HTML_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const pinnedHtml = new Map();
const pinnedHtmlInFlight = new Map();
const verifiedPinHtml = new WeakMap();
function getVerifiedPinnedHtml(pin) {
    if (!pin || pin.webVersionCache.type !== 'local')
        return undefined;
    return verifiedPinHtml.get(pin);
}
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i;
const LOGGED_OUT_PAGE = /<html\b[^>]*\bid\s*=\s*["']?whatsapp-web-logged-out["'\s>]/i;
class LoggedOutPageError extends Error {
}
class HashMismatchError extends Error {
    expected;
    actual;
    constructor(expected, actual) {
        super(`SHA-256 mismatch (expected ${expected}, got ${actual})`);
        this.expected = expected;
        this.actual = actual;
    }
}
function webVersionPinConfigError(env) {
    const rawVersion = typeof env.WWEBJS_WEB_VERSION === 'string' ? env.WWEBJS_WEB_VERSION.trim() : '';
    const lc = rawVersion.toLowerCase();
    const isNative = !rawVersion || lc === 'off';
    const isAuto = lc === 'auto' || lc === 'latest';
    const isPinned = !isNative && !isAuto;
    const rawSha = typeof env.WWEBJS_WEB_VERSION_SHA256 === 'string' ? env.WWEBJS_WEB_VERSION_SHA256.trim() : '';
    const allowUnverified = env.WWEBJS_WEB_VERSION_ALLOW_UNVERIFIED === 'true';
    if (rawSha !== '') {
        if (!SHA256_HEX_PATTERN.test(rawSha)) {
            return `WWEBJS_WEB_VERSION_SHA256 must be a 64-character hexadecimal SHA-256 digest (got ${JSON.stringify(rawSha)})`;
        }
        if (!isPinned) {
            return 'WWEBJS_WEB_VERSION_SHA256 requires WWEBJS_WEB_VERSION to be set to an exact build (never unset, "off", "auto", or "latest")';
        }
    }
    if (isAuto && !allowUnverified) {
        return (`WWEBJS_WEB_VERSION=${rawVersion} fetches remote WhatsApp Web HTML without an integrity check; ` +
            'set WWEBJS_WEB_VERSION_ALLOW_UNVERIFIED=true to opt in explicitly, or leave WWEBJS_WEB_VERSION unset for the first-party build');
    }
    if (isPinned && rawSha === '' && !allowUnverified) {
        return (`WWEBJS_WEB_VERSION=${rawVersion} requires WWEBJS_WEB_VERSION_SHA256 (64-char hex) for integrity verification, ` +
            'or explicit opt-in via WWEBJS_WEB_VERSION_ALLOW_UNVERIFIED=true');
    }
    return null;
}
function sha256Hex(bytes) {
    return (0, crypto_1.createHash)('sha256').update(bytes).digest('hex');
}
function sha256Matches(bytes, expectedLowerHex) {
    const actualBuf = (0, crypto_1.createHash)('sha256').update(bytes).digest();
    const expectedBuf = Buffer.from(expectedLowerHex, 'hex');
    return actualBuf.length === expectedBuf.length && (0, crypto_1.timingSafeEqual)(actualBuf, expectedBuf);
}
function assertValidHtmlBytes(bytes) {
    const html = bytes.toString('utf8');
    if (html.length < PINNED_HTML_MIN_LENGTH || !/<html/i.test(html)) {
        throw new Error('the response is not a WhatsApp Web page');
    }
    if (LOGGED_OUT_PAGE.test(html)) {
        throw new LoggedOutPageError('the response is the WhatsApp Web logged-out page, not the app');
    }
}
const rejectedBuilds = new Set();
const MAX_AUTO_BUILDS = 3;
function __resetWebVersionCache() {
    cachedCurrentVersion = undefined;
    cachedAt = 0;
    inFlight = null;
    lastFailureAt = 0;
    cachedCandidates = [];
    warnedRemoteTrust = false;
    pinnedHtml.clear();
    pinnedHtmlInFlight.clear();
    rejectedBuilds.clear();
}
function warnRemoteTrustOnce(pin) {
    if (warnedRemoteTrust)
        return;
    warnedRemoteTrust = true;
    logger.warn('WhatsApp Web build pinned to remote HTML served into the web.whatsapp.com origin WITHOUT an integrity check', {
        action: 'web_version_remote_pin',
        webVersion: pin.webVersion,
        remotePath: splitCredentials(pin.webVersionCache.remotePath).href,
        optOut: 'set WWEBJS_WEB_VERSION=off for the first-party build served by WhatsApp, or point WWEBJS_WEB_VERSION_REMOTE_PATH at an operator-controlled copy',
    });
}
function warnResolveFailed(reason, previous) {
    if (previous) {
        logger.warn('Could not refresh the WhatsApp Web build from the wa-version registry; keeping the previous pin', {
            action: 'web_version_refresh_failed',
            reason,
            webVersion: previous,
            registry: exports.WA_VERSION_REGISTRY_URL,
        });
        return;
    }
    logger.warn('Could not resolve a WhatsApp Web build from the wa-version registry — continuing WITHOUT a pin', {
        action: 'web_version_resolve_failed',
        reason,
        registry: exports.WA_VERSION_REGISTRY_URL,
        consequence: "whatsapp-web.js selects the build itself, which on some setups authenticates then never reaches 'ready'",
        remedy: 'confirm the host can reach the registry URL, or set WWEBJS_WEB_VERSION to an exact build (or "off" to accept the first-party build)',
    });
}
function buildRemotePin(version) {
    const template = process.env.WWEBJS_WEB_VERSION_REMOTE_PATH?.trim() || DEFAULT_REMOTE_TEMPLATE;
    return {
        webVersion: version,
        webVersionCache: { type: 'remote', remotePath: template.replace('{version}', version) },
    };
}
function rankSettledWebVersions(versions, now, currentVersion, skip = new Set()) {
    const settled = [];
    if (Array.isArray(versions)) {
        const settledCutoff = now - exports.WEB_VERSION_SETTLE_MS;
        for (const raw of versions) {
            if (!raw || typeof raw !== 'object')
                continue;
            const e = raw;
            if (typeof e.version !== 'string' || !/^\d/.test(e.version) || skip.has(e.version))
                continue;
            if (e.beta === true)
                continue;
            const released = typeof e.released === 'string' ? Date.parse(e.released) : NaN;
            if (!Number.isFinite(released) || released > settledCutoff)
                continue;
            const expire = typeof e.expire === 'string' ? Date.parse(e.expire) : NaN;
            if (Number.isFinite(expire) && expire <= now)
                continue;
            settled.push({ version: e.version, released });
        }
    }
    const ranked = settled.sort((a, b) => b.released - a.released).map(e => e.version);
    if (currentVersion && !skip.has(currentVersion) && !ranked.includes(currentVersion))
        ranked.push(currentVersion);
    return [...new Set(ranked)];
}
function pickSettledWebVersion(versions, now, currentVersion, skip = new Set()) {
    return rankSettledWebVersions(versions, now, currentVersion, skip)[0] ?? null;
}
async function resolveCurrentWebVersion(fetcher = fetch) {
    const previous = cachedCurrentVersion ?? null;
    if (previous && Date.now() - cachedAt < CACHE_TTL_MS)
        return previous;
    if (inFlight)
        return inFlight;
    if (lastFailureAt && Date.now() - lastFailureAt < FAILURE_BACKOFF_MS)
        return previous;
    inFlight = (async () => {
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 5000);
            try {
                const res = await fetcher(exports.WA_VERSION_REGISTRY_URL, { signal: controller.signal });
                if (!res.ok)
                    throw new Error(`HTTP ${res.status}`);
                const json = (await res.json());
                const rawCurrent = typeof json.currentVersion === 'string' && /^\d/.test(json.currentVersion) ? json.currentVersion : null;
                const ranked = rankSettledWebVersions(json.versions, Date.now(), rawCurrent, rejectedBuilds);
                if (ranked.length) {
                    cachedCandidates = ranked;
                    cachedCurrentVersion = ranked[0];
                    cachedAt = Date.now();
                    return ranked[0];
                }
                lastFailureAt = Date.now();
                warnResolveFailed('the registry carried no usable build', previous);
                return previous;
            }
            finally {
                clearTimeout(timer);
            }
        }
        catch (error) {
            lastFailureAt = Date.now();
            warnResolveFailed(error instanceof Error ? error.message : String(error), previous);
            return previous;
        }
        finally {
            inFlight = null;
        }
    })();
    return inFlight;
}
async function resolveWebVersionPin(fetcher = fetch, cacheDir) {
    const raw = process.env.WWEBJS_WEB_VERSION?.trim();
    const lc = raw?.toLowerCase();
    if (!raw || lc === 'off')
        return undefined;
    const configError = webVersionPinConfigError(process.env);
    if (configError) {
        logger.warn('Refusing WhatsApp Web remote version pin; continuing with the native first-party build', {
            action: 'web_version_pin_rejected',
            reason: configError,
        });
        return undefined;
    }
    const rawSha = process.env.WWEBJS_WEB_VERSION_SHA256?.trim();
    const expectedSha256 = rawSha ? rawSha.toLowerCase() : undefined;
    if (lc !== 'latest' && lc !== 'auto') {
        const pin = buildRemotePin(raw);
        if (expectedSha256) {
            if (!cacheDir) {
                logger.warn('Cannot verify WWEBJS_WEB_VERSION_SHA256 without a local cache directory; dropping pin', {
                    action: 'web_version_pin_rejected',
                    webVersion: raw,
                });
                return undefined;
            }
            return localisePin(pin, cacheDir, fetcher, false, expectedSha256);
        }
        warnRemoteTrustOnce(pin);
        return cacheDir ? localisePin(pin, cacheDir, fetcher, false) : pin;
    }
    for (let attempt = 1;; attempt++) {
        const current = await resolveCurrentWebVersion(fetcher);
        if (!current)
            return undefined;
        const pin = buildRemotePin(current);
        warnRemoteTrustOnce(pin);
        if (!cacheDir)
            return pin;
        const local = await localisePin(pin, cacheDir, fetcher, attempt < MAX_AUTO_BUILDS);
        if (local || !rejectedBuilds.has(current) || attempt >= MAX_AUTO_BUILDS)
            return local;
    }
}
function assertSafeCacheDir(cacheDir) {
    try {
        const stat = fs.lstatSync(cacheDir);
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
            throw new Error('cache directory must be a real directory, not a symlink');
        }
    }
    catch (err) {
        if (err.code !== 'ENOENT')
            throw err;
    }
}
function readCachedFileNoFollow(filePath) {
    const noFollow = fs.constants.O_NOFOLLOW ?? 0;
    let fd;
    try {
        fd = fs.openSync(filePath, fs.constants.O_RDONLY | noFollow);
    }
    catch (err) {
        const code = err.code;
        if (code === 'ENOENT')
            return { status: 'missing' };
        if (code === 'ELOOP')
            return { status: 'unsafe' };
        throw err;
    }
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile())
            return { status: 'unsafe' };
        return { status: 'ok', bytes: fs.readFileSync(fd) };
    }
    finally {
        fs.closeSync(fd);
    }
}
function removeIfSymlinkOrFile(filePath) {
    try {
        const stat = fs.lstatSync(filePath);
        if (stat.isSymbolicLink() || stat.isFile()) {
            fs.rmSync(filePath, { force: true });
        }
    }
    catch {
    }
}
async function localisePin(pin, cacheDir, fetcher, willRetry, expectedSha256) {
    const { webVersion } = pin;
    const { remotePath } = pin.webVersionCache;
    try {
        if (!/^\d[\w.-]*$/.test(webVersion))
            throw new Error('the version is not a WhatsApp Web build number');
        assertSafeCacheDir(cacheDir);
        const cachedFile = path.join(cacheDir, `${webVersion}.html`);
        if (expectedSha256) {
            const readResult = readCachedFileNoFollow(cachedFile);
            if (readResult.status === 'unsafe') {
                logger.warn('Cached WhatsApp Web HTML is a symlink or non-regular file; removing entry and re-fetching', {
                    action: 'web_version_html_hash_mismatch',
                    source: 'cache',
                    reason: 'symlink_or_non_regular',
                    webVersion,
                    expectedSha256,
                    cacheFile: cachedFile,
                });
                removeIfSymlinkOrFile(cachedFile);
                pinnedHtml.delete(remotePath);
            }
            else if (readResult.status === 'ok') {
                const diskBytes = readResult.bytes;
                if (sha256Matches(diskBytes, expectedSha256)) {
                    assertValidHtmlBytes(diskBytes);
                    const now = new Date();
                    try {
                        fs.chmodSync(cacheDir, 0o700);
                        fs.chmodSync(cachedFile, 0o600);
                        fs.utimesSync(cachedFile, now, now);
                    }
                    catch {
                    }
                    pruneStalePinnedHtml(cacheDir, cachedFile);
                    const localPin = {
                        webVersion,
                        webVersionCache: { type: 'local', path: cacheDir, strict: true },
                    };
                    verifiedPinHtml.set(localPin, diskBytes);
                    return localPin;
                }
                logger.warn('Cached WhatsApp Web HTML failed SHA-256 verification; deleting tampered cache file and re-fetching', {
                    action: 'web_version_html_hash_mismatch',
                    source: 'cache',
                    webVersion,
                    expectedSha256,
                    actualSha256: sha256Hex(diskBytes),
                    cacheFile: cachedFile,
                });
                fs.rmSync(cachedFile, { force: true });
                pinnedHtml.delete(remotePath);
            }
        }
        const rawBytes = await fetchPinnedHtml(remotePath, fetcher, expectedSha256);
        writePinnedHtml(cacheDir, webVersion, rawBytes);
        const localPin = {
            webVersion,
            webVersionCache: { type: 'local', path: cacheDir, strict: true },
        };
        if (expectedSha256) {
            verifiedPinHtml.set(localPin, rawBytes);
        }
        return localPin;
    }
    catch (error) {
        if (error instanceof HashMismatchError) {
            logger.warn('Pinned WhatsApp Web HTML failed SHA-256 verification; refusing pin and continuing WITHOUT a pin', {
                action: 'web_version_html_hash_mismatch',
                source: 'remote',
                webVersion,
                expectedSha256: error.expected,
                actualSha256: error.actual,
                remotePath: splitCredentials(remotePath).href,
            });
            return undefined;
        }
        if (error instanceof LoggedOutPageError) {
            const first = !rejectedBuilds.has(webVersion);
            rejectedBuilds.add(webVersion);
            cachedCandidates = cachedCandidates.filter(v => v !== webVersion);
            if (willRetry) {
                if (cachedCurrentVersion === webVersion) {
                    cachedCurrentVersion = cachedCandidates[0];
                    cachedAt = cachedCurrentVersion ? Date.now() : 0;
                }
                if (first) {
                    logger.warn('The registry build is the WhatsApp Web logged-out page, not the app; trying an older settled build', {
                        action: 'web_version_html_rejected',
                        webVersion,
                        remotePath: splitCredentials(remotePath).href,
                    });
                }
                return undefined;
            }
            if (cachedCurrentVersion === webVersion) {
                cachedCurrentVersion = undefined;
                cachedAt = 0;
            }
        }
        logger.warn('Could not load the pinned WhatsApp Web build; continuing WITHOUT a pin', {
            action: 'web_version_html_unavailable',
            reason: error instanceof Error ? error.message : String(error),
            webVersion,
            remotePath: splitCredentials(remotePath).href,
            consequence: "the live WhatsApp Web build loads instead, which on some setups authenticates then never reaches 'ready'",
            remedy: 'confirm the host can reach remotePath, pin a build the registry still serves in WWEBJS_WEB_VERSION, or point WWEBJS_WEB_VERSION_REMOTE_PATH at a reachable copy',
        });
        return undefined;
    }
}
function fetchPinnedHtml(remotePath, fetcher, expectedSha256) {
    const cached = pinnedHtml.get(remotePath);
    if (cached) {
        if (!expectedSha256 || sha256Matches(cached, expectedSha256))
            return Promise.resolve(cached);
        pinnedHtml.delete(remotePath);
    }
    const flightKey = expectedSha256 ? `${remotePath}\0${expectedSha256}` : remotePath;
    let pending = pinnedHtmlInFlight.get(flightKey);
    if (!pending) {
        pending = downloadPinnedHtml(remotePath, fetcher, expectedSha256).finally(() => pinnedHtmlInFlight.delete(flightKey));
        pinnedHtmlInFlight.set(flightKey, pending);
    }
    return pending;
}
async function readBoundedResponseBytes(res, maxBytes, controller) {
    const headerLen = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : null;
    if (headerLen !== null && /^\d+$/.test(headerLen.trim()) && Number(headerLen.trim()) > maxBytes) {
        controller.abort();
        throw new Error(`the response exceeds maximum size of ${maxBytes} bytes`);
    }
    const body = res.body;
    if (body && typeof body.getReader === 'function') {
        const reader = body.getReader();
        const chunks = [];
        let total = 0;
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done)
                    break;
                if (!value || value.byteLength === 0)
                    continue;
                total += value.byteLength;
                if (total > maxBytes) {
                    await reader.cancel().catch(() => undefined);
                    controller.abort();
                    throw new Error(`the response exceeds maximum size of ${maxBytes} bytes`);
                }
                chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
            }
            return Buffer.concat(chunks, total);
        }
        finally {
            try {
                reader.releaseLock();
            }
            catch {
            }
        }
    }
    const rawBytes = typeof res.arrayBuffer === 'function'
        ? Buffer.from(await res.arrayBuffer())
        : Buffer.from(await res.text(), 'utf8');
    if (rawBytes.length > maxBytes) {
        controller.abort();
        throw new Error(`the response exceeds maximum size of ${maxBytes} bytes`);
    }
    return rawBytes;
}
async function downloadPinnedHtml(remotePath, fetcher, expectedSha256) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, exports.PINNED_HTML_TIMEOUT_MS);
    try {
        const { href, authorization } = splitCredentials(remotePath);
        const headers = authorization ? { Authorization: authorization } : {};
        const res = await fetcher(href, { signal: controller.signal, headers });
        if (!res.ok)
            throw new Error(`HTTP ${res.status}`);
        const rawBytes = await readBoundedResponseBytes(res, exports.MAX_WEB_VERSION_HTML_BYTES, controller);
        if (expectedSha256 && !sha256Matches(rawBytes, expectedSha256)) {
            throw new HashMismatchError(expectedSha256, sha256Hex(rawBytes));
        }
        assertValidHtmlBytes(rawBytes);
        pinnedHtml.clear();
        pinnedHtml.set(remotePath, rawBytes);
        return rawBytes;
    }
    catch (error) {
        if (timedOut)
            throw new Error(`no answer within ${exports.PINNED_HTML_TIMEOUT_MS} ms`, { cause: error });
        throw error;
    }
    finally {
        clearTimeout(timer);
    }
}
function splitCredentials(remotePath) {
    let url;
    try {
        url = new URL(remotePath);
    }
    catch {
        return { href: remotePath };
    }
    if (!url.username && !url.password)
        return { href: remotePath };
    const decode = (part) => {
        try {
            return decodeURIComponent(part);
        }
        catch {
            return part;
        }
    };
    const authorization = `Basic ${Buffer.from(`${decode(url.username)}:${decode(url.password)}`).toString('base64')}`;
    url.username = '';
    url.password = '';
    return { href: url.href, authorization };
}
function writePinnedHtml(cacheDir, version, rawBytes) {
    assertSafeCacheDir(cacheDir);
    fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    assertSafeCacheDir(cacheDir);
    try {
        fs.chmodSync(cacheDir, 0o700);
    }
    catch {
    }
    const file = path.join(cacheDir, `${version}.html`);
    const tmp = `${file}.${(0, crypto_1.randomUUID)()}.tmp`;
    const noFollow = fs.constants.O_NOFOLLOW ?? 0;
    try {
        const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollow, 0o600);
        try {
            fs.writeFileSync(fd, rawBytes);
        }
        finally {
            fs.closeSync(fd);
        }
        try {
            fs.chmodSync(tmp, 0o600);
        }
        catch {
        }
        fs.renameSync(tmp, file);
    }
    catch (error) {
        fs.rmSync(tmp, { force: true });
        throw error;
    }
    pruneStalePinnedHtml(cacheDir, file);
}
function pruneStalePinnedHtml(cacheDir, keepFile) {
    for (const name of fs.readdirSync(cacheDir)) {
        const other = path.join(cacheDir, name);
        if (other === keepFile)
            continue;
        try {
            if (Date.now() - fs.statSync(other).mtimeMs > PINNED_HTML_KEEP_MS)
                fs.rmSync(other, { force: true });
        }
        catch {
        }
    }
}
function getEffectiveWebVersionInfo() {
    const raw = process.env.WWEBJS_WEB_VERSION?.trim();
    const lc = raw?.toLowerCase();
    if (!raw || lc === 'off')
        return { version: null, source: 'native' };
    if (webVersionPinConfigError(process.env) !== null)
        return { version: null, source: 'native' };
    if (lc === 'latest' || lc === 'auto')
        return { version: cachedCurrentVersion ?? null, source: 'auto' };
    return { version: raw, source: 'pinned' };
}
//# sourceMappingURL=wa-web-version.js.map