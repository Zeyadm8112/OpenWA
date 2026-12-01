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
exports.applyDatabaseSection = applyDatabaseSection;
exports.applyRedisSection = applyRedisSection;
exports.applyStorageSection = applyStorageSection;
exports.applyEngineSection = applyEngineSection;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const common_1 = require("@nestjs/common");
const configuration_1 = require("../../config/configuration");
const env_precedence_1 = require("../../config/env-precedence");
const env_validation_1 = require("../../config/env.validation");
const puppeteer_args_1 = require("../../config/puppeteer-args");
const docker_1 = require("../docker");
function hasPathControlChar(value) {
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f)
            return true;
    }
    return false;
}
function resolveCanonicalAncestorPath(targetPath) {
    const trailing = [];
    let cursor = path.resolve(targetPath);
    while (true) {
        try {
            const real = fs.realpathSync(cursor);
            return trailing.length > 0 ? path.join(real, ...trailing.reverse()) : real;
        }
        catch (error) {
            const code = error.code;
            if (code === 'ENOENT') {
                let isDanglingSymlink;
                try {
                    isDanglingSymlink = fs.lstatSync(cursor).isSymbolicLink();
                }
                catch {
                    isDanglingSymlink = false;
                }
                if (isDanglingSymlink) {
                    throw new Error('dangling symlink', { cause: error });
                }
            }
            const parent = path.dirname(cursor);
            if (parent === cursor || (code !== 'ENOENT' && code !== 'ENOTDIR')) {
                throw error;
            }
            trailing.push(path.basename(cursor));
            cursor = parent;
        }
    }
}
function isStrictlyInside(baseDir, candidate) {
    const rel = path.relative(baseDir, candidate);
    return rel !== '' && rel !== '.' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}
function assertContainedDataSubpath(fieldLabel, submitted, current) {
    if (hasPathControlChar(submitted)) {
        throw new common_1.BadRequestException(`Invalid configuration value for ${fieldLabel}: control characters and line breaks are not allowed`);
    }
    const trimmed = submitted.trim();
    if (trimmed === current?.trim())
        return undefined;
    if (trimmed.split(/[\\/]+/).includes('..')) {
        throw new common_1.BadRequestException(`Refusing to save ${fieldLabel} '${submitted}': parent traversal ('..') segments are not allowed`);
    }
    const cwd = process.cwd();
    const dataRoot = path.resolve(cwd, configuration_1.DEFAULT_DATA_DIR);
    const resolvedTarget = path.resolve(cwd, trimmed);
    if (!isStrictlyInside(dataRoot, resolvedTarget)) {
        throw new common_1.BadRequestException(`Refusing to save ${fieldLabel} '${submitted}': path must be a subdirectory inside ${configuration_1.DEFAULT_DATA_DIR}`);
    }
    try {
        const canonicalRoot = resolveCanonicalAncestorPath(dataRoot);
        const canonicalTarget = resolveCanonicalAncestorPath(resolvedTarget);
        if (!isStrictlyInside(canonicalRoot, canonicalTarget)) {
            throw new common_1.BadRequestException(`Refusing to save ${fieldLabel} '${submitted}': resolved path escapes ${configuration_1.DEFAULT_DATA_DIR}`);
        }
    }
    catch (error) {
        if (error instanceof common_1.BadRequestException)
            throw error;
        throw new common_1.BadRequestException(`Refusing to save ${fieldLabel} '${submitted}': path cannot be safely resolved inside ${configuration_1.DEFAULT_DATA_DIR}`);
    }
    return trimmed;
}
function setSecret(updates, key, value) {
    if (value)
        updates[key] = value;
}
function nextBootValue(key, existing) {
    return (0, env_precedence_1.isEnvPinned)(key) ? process.env[key] : existing[key];
}
function portValue(label, value) {
    const port = value.trim();
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
        throw new common_1.BadRequestException(`${label} must be an integer port in [1, 65535] (got ${JSON.stringify(value)})`);
    }
    return port;
}
function sectionType(section, key, sent, existing, allowed) {
    if (sent)
        return sent;
    const stored = allowed.find(v => v === existing[key]);
    const pinned = (0, env_precedence_1.isEnvPinned)(key) ? allowed.find(v => v === process.env[key]) : undefined;
    if (stored && pinned && stored !== pinned)
        return null;
    const type = stored ?? pinned;
    if (type === undefined) {
        throw new common_1.BadRequestException(`${section}.type must be one of the following values: ${allowed.join(', ')}`);
    }
    return type;
}
function applyDatabaseSection(database, existing, ctx) {
    const { updates, staleKeys, profiles } = ctx;
    const type = sectionType('database', 'DATABASE_TYPE', database.type, existing, ['sqlite', 'postgres']);
    if (type === null)
        return;
    if (database.type)
        updates.DATABASE_TYPE = database.type;
    if (database.builtIn !== undefined) {
        updates.POSTGRES_BUILTIN = database.builtIn ? 'true' : 'false';
    }
    const dbBuiltIn = database.builtIn ?? (0, docker_1.namesBundledContainer)('postgres', existing.DATABASE_HOST);
    if (type === 'postgres') {
        const preserveBundledDetails = dbBuiltIn &&
            database.builtIn === undefined &&
            existing.DATABASE_TYPE === 'postgres' &&
            (0, docker_1.hostPinnedElsewhere)('postgres');
        if (dbBuiltIn && !preserveBundledDetails) {
            updates.DATABASE_HOST = 'postgres';
            updates.DATABASE_PORT = '5432';
            const servesStored = existing.DATABASE_TYPE === 'postgres' &&
                nextBootValue('DATABASE_TYPE', existing) === 'postgres' &&
                (0, docker_1.namesBundledContainer)('postgres', nextBootValue('DATABASE_HOST', existing));
            const servesRunning = process.env.DATABASE_TYPE === 'postgres' && (0, docker_1.namesBundledContainer)('postgres', process.env.DATABASE_HOST);
            const kept = servesStored ? existing : servesRunning ? process.env : {};
            updates.DATABASE_USERNAME = kept.DATABASE_USERNAME || 'openwa';
            const storedPassword = existing.DATABASE_TYPE === 'postgres' &&
                ((0, docker_1.namesBundledContainer)('postgres', existing.DATABASE_HOST) ||
                    (0, docker_1.namesBundledContainer)('postgres', nextBootValue('DATABASE_HOST', existing)))
                ? existing.DATABASE_PASSWORD
                : servesRunning
                    ? process.env.DATABASE_PASSWORD
                    : undefined;
            updates.DATABASE_PASSWORD = database.password || storedPassword || 'openwa';
            updates.DATABASE_NAME = kept.DATABASE_NAME || 'openwa';
            updates.POSTGRES_SCHEMA = kept.POSTGRES_SCHEMA || 'public';
        }
        else if (!dbBuiltIn) {
            if ((existing.DATABASE_TYPE !== 'postgres' || (0, docker_1.namesBundledContainer)('postgres', existing.DATABASE_HOST)) &&
                !database.password) {
                staleKeys.add('DATABASE_PASSWORD');
            }
            if (database.host !== undefined)
                updates.DATABASE_HOST = database.host.trim() || 'localhost';
            if (database.port !== undefined) {
                updates.DATABASE_PORT = database.port.trim() ? portValue('database.port', database.port) : '5432';
            }
            if (database.username !== undefined)
                updates.DATABASE_USERNAME = database.username.trim() || 'postgres';
            setSecret(updates, 'DATABASE_PASSWORD', database.password);
            if (database.database !== undefined)
                updates.DATABASE_NAME = database.database || 'openwa';
            else if (existing.DATABASE_TYPE !== 'postgres' && nextBootValue('DATABASE_TYPE', existing) !== 'postgres') {
                staleKeys.add('DATABASE_NAME');
            }
            if (database.schema !== undefined) {
                const schemaError = database.schema ? (0, env_validation_1.postgresSchemaError)(database.schema) : null;
                if (schemaError)
                    throw new common_1.BadRequestException(schemaError);
                updates.POSTGRES_SCHEMA = database.schema || 'public';
            }
        }
        if (dbBuiltIn)
            profiles.push('postgres');
        if (database.poolSize !== undefined && database.poolSize !== null) {
            if (!Number.isSafeInteger(database.poolSize) || database.poolSize < 0) {
                throw new common_1.BadRequestException(`database.poolSize must be a non-negative integer of at most ${Number.MAX_SAFE_INTEGER} (got ${JSON.stringify(database.poolSize)})`);
            }
            updates.DATABASE_POOL_SIZE = String(database.poolSize || 10);
        }
        if (dbBuiltIn && !(0, docker_1.hostPinnedElsewhere)('postgres')) {
            updates.DATABASE_SSL = 'false';
            staleKeys.add('DATABASE_SSL_REJECT_UNAUTHORIZED');
        }
        else if (!preserveBundledDetails && database.sslEnabled !== undefined) {
            updates.DATABASE_SSL = database.sslEnabled ? 'true' : 'false';
            if (database.sslEnabled) {
                updates.DATABASE_SSL_REJECT_UNAUTHORIZED = database.sslRejectUnauthorized === false ? 'false' : 'true';
            }
        }
    }
    else {
        updates.POSTGRES_BUILTIN = 'false';
        if (existing.DATABASE_TYPE === 'postgres')
            staleKeys.add('DATABASE_NAME');
        for (const k of [
            'DATABASE_HOST',
            'DATABASE_PORT',
            'DATABASE_USERNAME',
            'DATABASE_PASSWORD',
            'DATABASE_POOL_SIZE',
            'DATABASE_SSL',
            'DATABASE_SSL_REJECT_UNAUTHORIZED',
            'POSTGRES_SCHEMA',
        ]) {
            staleKeys.add(k);
        }
    }
}
function applyRedisSection(redis, existing, ctx) {
    const { updates, staleKeys, profiles } = ctx;
    if (redis.enabled !== undefined)
        updates.REDIS_ENABLED = redis.enabled ? 'true' : 'false';
    if (redis.builtIn !== undefined)
        updates.REDIS_BUILTIN = redis.builtIn ? 'true' : 'false';
    const redisBuiltIn = redis.builtIn ?? (0, docker_1.namesBundledContainer)('redis', existing.REDIS_HOST);
    if (redisBuiltIn && (redis.builtIn !== undefined || !(0, docker_1.hostPinnedElsewhere)('redis'))) {
        updates.REDIS_HOST = 'redis';
        updates.REDIS_PORT = '6379';
        if (!(0, docker_1.hostPinnedElsewhere)('redis')) {
            updates.REDIS_TLS = 'false';
            staleKeys.add('REDIS_USERNAME');
        }
        const keepPassword = (0, docker_1.datastoreInUse)('redis', key => existing[key]) &&
            ((0, docker_1.namesBundledContainer)('redis', existing.REDIS_HOST) ||
                (0, docker_1.namesBundledContainer)('redis', nextBootValue('REDIS_HOST', existing)));
        const servesRunning = (0, docker_1.datastoreInUse)('redis', key => process.env[key]) && (0, docker_1.namesBundledContainer)('redis', process.env.REDIS_HOST);
        const storedBuiltinPassword = keepPassword
            ? existing.REDIS_PASSWORD
            : servesRunning
                ? process.env.REDIS_PASSWORD
                : undefined;
        if (!redis.password) {
            if (storedBuiltinPassword) {
                updates.REDIS_PASSWORD = storedBuiltinPassword;
            }
            else {
                staleKeys.add('REDIS_PASSWORD');
            }
        }
    }
    else if (!redisBuiltIn) {
        if ((0, docker_1.namesBundledContainer)('redis', existing.REDIS_HOST) && !redis.password) {
            staleKeys.add('REDIS_PASSWORD');
        }
        if (redis.host !== undefined)
            updates.REDIS_HOST = redis.host.trim() || 'localhost';
        if (redis.port !== undefined) {
            updates.REDIS_PORT = redis.port.trim() ? portValue('redis.port', redis.port) : '6379';
        }
    }
    setSecret(updates, 'REDIS_PASSWORD', redis.password);
    const saved = (key) => updates[key] ?? existing[key];
    if ((0, docker_1.datastoreInUse)('redis', key => ((0, env_precedence_1.isEnvPinned)(key) ? process.env[key] : saved(key)))) {
        if (redisBuiltIn)
            profiles.push('redis');
    }
    else if (!(0, docker_1.datastoreInUse)('redis', saved)) {
        updates.REDIS_BUILTIN = 'false';
        if ((0, docker_1.namesBundledContainer)('redis', saved('REDIS_HOST')))
            staleKeys.add('REDIS_HOST');
    }
}
function applyStorageSection(storage, existing, ctx) {
    const { updates, staleKeys, profiles } = ctx;
    const type = sectionType('storage', 'STORAGE_TYPE', storage.type, existing, ['local', 's3']);
    if (type === null)
        return;
    if (storage.type)
        updates.STORAGE_TYPE = storage.type;
    if (storage.builtIn !== undefined) {
        updates.MINIO_BUILTIN = storage.builtIn ? 'true' : 'false';
    }
    if (type === 'local') {
        updates.MINIO_BUILTIN = 'false';
        if (storage.localPath !== undefined) {
            const localPath = assertContainedDataSubpath('storage.localPath', storage.localPath || './data/media', nextBootValue('STORAGE_LOCAL_PATH', existing));
            if (localPath !== undefined)
                updates.STORAGE_LOCAL_PATH = localPath;
        }
        for (const k of [
            'S3_ENDPOINT',
            'S3_ACCESS_KEY_ID',
            'S3_SECRET_ACCESS_KEY',
            'S3_ACCESS_KEY',
            'S3_SECRET_KEY',
            'S3_BUCKET',
            'S3_REGION',
        ]) {
            staleKeys.add(k);
        }
    }
    else {
        staleKeys.add('STORAGE_LOCAL_PATH');
        const storageBuiltIn = storage.builtIn ?? (0, docker_1.namesBundledContainer)('minio', existing.S3_ENDPOINT);
        if (storageBuiltIn &&
            (storage.builtIn !== undefined || existing.STORAGE_TYPE !== 's3' || !(0, docker_1.hostPinnedElsewhere)('minio'))) {
            const keepKeys = existing.STORAGE_TYPE === 's3' &&
                ((0, docker_1.namesBundledContainer)('minio', existing.S3_ENDPOINT) ||
                    (0, docker_1.namesBundledContainer)('minio', nextBootValue('S3_ENDPOINT', existing)));
            const servesRunning = process.env.STORAGE_TYPE === 's3' && (0, docker_1.namesBundledContainer)('minio', process.env.S3_ENDPOINT);
            const keys = keepKeys ? existing : servesRunning ? process.env : {};
            updates.S3_ENDPOINT = 'http://minio:9000';
            updates.S3_ACCESS_KEY_ID = keys.S3_ACCESS_KEY_ID || keys.S3_ACCESS_KEY || 'minioadmin';
            updates.S3_SECRET_ACCESS_KEY = keys.S3_SECRET_ACCESS_KEY || keys.S3_SECRET_KEY || 'minioadmin';
            const servesStored = existing.STORAGE_TYPE === 's3' &&
                nextBootValue('STORAGE_TYPE', existing) === 's3' &&
                (0, docker_1.namesBundledContainer)('minio', nextBootValue('S3_ENDPOINT', existing));
            const kept = servesStored ? existing : servesRunning ? process.env : {};
            updates.S3_BUCKET = kept.S3_BUCKET || 'openwa';
            updates.S3_REGION = kept.S3_REGION || 'us-east-1';
        }
        else if (!storageBuiltIn) {
            if (existing.STORAGE_TYPE !== 's3' || (0, docker_1.namesBundledContainer)('minio', existing.S3_ENDPOINT)) {
                if (!storage.s3AccessKey)
                    staleKeys.add('S3_ACCESS_KEY_ID');
                if (!storage.s3SecretKey)
                    staleKeys.add('S3_SECRET_ACCESS_KEY');
                staleKeys.add('S3_ACCESS_KEY');
                staleKeys.add('S3_SECRET_KEY');
                if (!storage.s3Endpoint)
                    staleKeys.add('S3_ENDPOINT');
            }
            if (storage.s3Bucket !== undefined)
                updates.S3_BUCKET = storage.s3Bucket;
            if (storage.s3Region !== undefined)
                updates.S3_REGION = storage.s3Region || 'ap-southeast-1';
            setSecret(updates, 'S3_ACCESS_KEY_ID', storage.s3AccessKey);
            setSecret(updates, 'S3_SECRET_ACCESS_KEY', storage.s3SecretKey);
            if (storage.s3Endpoint !== undefined) {
                if (storage.s3Endpoint) {
                    updates.S3_ENDPOINT = storage.s3Endpoint;
                }
                else {
                    staleKeys.add('S3_ENDPOINT');
                }
            }
        }
        if (storageBuiltIn)
            profiles.push('minio');
    }
}
function applyEngineSection(engine, existing, ctx, engineFactory) {
    const { updates } = ctx;
    if (engine.type) {
        const validEngineIds = engineFactory.getAvailableEngines().map(e => e.id);
        if (!validEngineIds.includes(engine.type)) {
            throw new common_1.BadRequestException(`Unknown engine type: ${engine.type}`);
        }
        updates.ENGINE_TYPE = engine.type;
    }
    if (engine.headless !== undefined) {
        updates.PUPPETEER_HEADLESS = engine.headless ? 'true' : 'false';
    }
    if (engine.sessionDataPath !== undefined) {
        const sessionDataPath = assertContainedDataSubpath('engine.sessionDataPath', engine.sessionDataPath || './data/sessions', nextBootValue('SESSION_DATA_PATH', existing));
        if (sessionDataPath !== undefined)
            updates.SESSION_DATA_PATH = sessionDataPath;
    }
    if (engine.browserArgs !== undefined) {
        if (engine.browserArgs) {
            const argsErr = (0, puppeteer_args_1.puppeteerArgsError)(engine.browserArgs);
            if (argsErr)
                throw new common_1.BadRequestException(argsErr);
        }
        const parsedArgs = (0, puppeteer_args_1.parsePuppeteerArgs)(engine.browserArgs);
        updates.PUPPETEER_ARGS = parsedArgs.length > 0 ? engine.browserArgs : configuration_1.DEFAULT_PUPPETEER_ARGS.join(' ');
    }
}
//# sourceMappingURL=config-sections.js.map