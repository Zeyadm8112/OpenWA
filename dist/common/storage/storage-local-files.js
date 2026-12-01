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
exports.StorageWalkRefusedError = void 0;
exports.iterateLocalFiles = iterateLocalFiles;
exports.getLocalFile = getLocalFile;
exports.openLocalFile = openLocalFile;
exports.putLocalFile = putLocalFile;
exports.putLocalStream = putLocalStream;
exports.deleteLocalFile = deleteLocalFile;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const promises_1 = require("stream/promises");
const path_safety_1 = require("../utils/path-safety");
const LOCAL_TRAVERSAL_MAX_DEPTH = 20;
class StorageWalkRefusedError extends Error {
    constructor(message, options) {
        super(message, options);
        this.name = 'StorageWalkRefusedError';
    }
}
exports.StorageWalkRefusedError = StorageWalkRefusedError;
const LOST_AND_FOUND = 'lost+found';
function isEnoent(error) {
    return error?.code === 'ENOENT';
}
const MAX_SYMLINK_DEPTH = 40;
const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const NOFOLLOW_WRITE_FLAGS = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | O_NOFOLLOW;
async function resolvePathLeftToRight(startDir, target, depth = 0) {
    if (depth > MAX_SYMLINK_DEPTH) {
        const err = new Error('Too many levels of symbolic links');
        err.code = 'ELOOP';
        throw err;
    }
    const parsed = path.parse(target);
    const isAbs = path.isAbsolute(target);
    let current = isAbs ? parsed.root : startDir;
    const remainder = isAbs ? target.slice(parsed.root.length) : target;
    const segments = remainder.split(/[/\\]+/).filter(Boolean);
    let missing = false;
    for (const segment of segments) {
        if (segment === '.')
            continue;
        if (segment === '..') {
            current = path.dirname(current);
            try {
                current = await fs.promises.realpath(current);
                missing = false;
            }
            catch (error) {
                if (!isEnoent(error))
                    throw error;
                missing = true;
            }
            continue;
        }
        const next = path.join(current, segment);
        if (missing) {
            current = next;
            continue;
        }
        let realNext = null;
        try {
            realNext = await fs.promises.realpath(next);
        }
        catch (error) {
            if (!isEnoent(error))
                throw error;
        }
        if (realNext !== null) {
            current = realNext;
            continue;
        }
        let stat = null;
        try {
            stat = await fs.promises.lstat(next);
        }
        catch (lstatError) {
            if (!isEnoent(lstatError))
                throw lstatError;
        }
        if (stat?.isSymbolicLink()) {
            const nestedTarget = await fs.promises.readlink(next);
            current = await resolvePathLeftToRight(current, nestedTarget, depth + 1);
            try {
                current = await fs.promises.realpath(current);
                missing = false;
            }
            catch (error) {
                if (!isEnoent(error))
                    throw error;
                missing = true;
            }
            continue;
        }
        current = next;
        missing = true;
    }
    return current;
}
async function assertAncestorsWithinRoot(localPath, realRoot, startPath, action, filePath) {
    const resolvedRoot = path.resolve(localPath);
    let current = path.resolve(startPath);
    for (;;) {
        let realCurrent = null;
        try {
            realCurrent = await fs.promises.realpath(current);
        }
        catch (error) {
            if (!isEnoent(error))
                throw error;
        }
        if (realCurrent !== null) {
            if (!(0, path_safety_1.isPathWithin)(realRoot, realCurrent)) {
                throw new Error(`Refusing to ${action} outside storage root: ${filePath}`);
            }
            return realCurrent;
        }
        let stat = null;
        try {
            stat = await fs.promises.lstat(current);
        }
        catch (lstatError) {
            if (!isEnoent(lstatError))
                throw lstatError;
        }
        if (stat?.isSymbolicLink()) {
            throw new Error(`Refusing to ${action} through symbolic link: ${filePath}`);
        }
        if (current === resolvedRoot)
            return realRoot;
        const parent = path.dirname(current);
        if (parent === current)
            return realRoot;
        current = parent;
    }
}
async function* iterateLocalFiles(localPath, prefix = '', options = {}) {
    const unreadable = (entry, error) => {
        if (!options.skipUnreadable)
            throw error;
        const detail = error instanceof StorageWalkRefusedError && error.cause instanceof Error ? error.cause : error;
        options.logger?.warn(`Skipping a storage path that cannot be enumerated: ${JSON.stringify(entry)} (${detail.message})`);
    };
    const root = prefix.endsWith('/') ? prefix.slice(0, -1) : '';
    if (root) {
        if (!(0, path_safety_1.isPathWithin)(localPath, root))
            return;
        let realRoot;
        let realTarget;
        try {
            realRoot = await fs.promises.realpath(localPath);
            realTarget = await fs.promises.realpath(path.join(localPath, root));
        }
        catch (error) {
            if (isEnoent(error))
                return;
            throw error;
        }
        if (!(0, path_safety_1.isPathWithin)(realRoot, realTarget)) {
            throw new Error(`Refusing to read outside storage root: ${root}`);
        }
    }
    const queue = [{ dir: root, depth: 0 }];
    while (queue.length > 0) {
        const { dir, depth } = queue.shift();
        if (depth >= LOCAL_TRAVERSAL_MAX_DEPTH) {
            unreadable(dir, new StorageWalkRefusedError(`Storage directory exceeds the maximum traversal depth: ${dir}`));
            continue;
        }
        const fullPath = path.join(localPath, dir);
        let entries;
        try {
            entries = await fs.promises.readdir(fullPath, { withFileTypes: true });
        }
        catch (error) {
            const code = error.code;
            if (code === 'ENOENT')
                continue;
            const permission = code === 'EACCES' || code === 'EPERM';
            if (dir === LOST_AND_FOUND && permission) {
                options.logger?.log(`Skipping the unreadable ${LOST_AND_FOUND} directory at the storage root`);
                continue;
            }
            unreadable(dir, permission
                ? new StorageWalkRefusedError(`Storage directory cannot be read: ${dir || '.'} (${code})`, { cause: error })
                : error);
            continue;
        }
        for (const entry of entries) {
            const relativePath = dir ? path.posix.join(dir, entry.name) : entry.name;
            if (entry.isDirectory()) {
                queue.push({ dir: relativePath, depth: depth + 1 });
            }
            else if (entry.isFile()) {
                yield relativePath;
            }
            else if (entry.isSymbolicLink()) {
                unreadable(relativePath, new StorageWalkRefusedError(`Storage path is a symbolic link and is not followed: ${relativePath}`));
            }
        }
    }
}
async function getLocalFile(localPath, filePath) {
    if (!(0, path_safety_1.isPathWithin)(localPath, filePath)) {
        throw new Error(`Refusing to read outside storage root: ${filePath}`);
    }
    const fullPath = path.join(localPath, filePath);
    const realRoot = await fs.promises.realpath(localPath);
    const realTarget = await fs.promises.realpath(fullPath);
    if (!(0, path_safety_1.isPathWithin)(realRoot, realTarget)) {
        throw new Error(`Refusing to read outside storage root: ${filePath}`);
    }
    return fs.promises.readFile(realTarget);
}
async function openLocalFile(localPath, filePath) {
    if (!(0, path_safety_1.isPathWithin)(localPath, filePath)) {
        throw new Error(`Refusing to read outside storage root: ${filePath}`);
    }
    const fullPath = path.join(localPath, filePath);
    const realRoot = await fs.promises.realpath(localPath);
    const realTarget = await fs.promises.realpath(fullPath);
    if (!(0, path_safety_1.isPathWithin)(realRoot, realTarget)) {
        throw new Error(`Refusing to read outside storage root: ${filePath}`);
    }
    const handle = await fs.promises.open(realTarget, 'r');
    try {
        const { size } = await handle.stat();
        return { stream: handle.createReadStream(), size };
    }
    catch (error) {
        await handle.close();
        throw error;
    }
}
async function resolveLocalWriteTarget(localPath, filePath) {
    if (!(0, path_safety_1.isPathWithin)(localPath, filePath)) {
        throw new Error(`Refusing to write outside storage root: ${filePath}`);
    }
    const resolvedRoot = path.resolve(localPath);
    const fullPath = path.resolve(resolvedRoot, filePath);
    if (fullPath === resolvedRoot) {
        throw new Error(`Refusing to write outside storage root: ${filePath}`);
    }
    const parentDir = path.dirname(fullPath);
    let realRoot;
    let realParent;
    if (parentDir === resolvedRoot) {
        try {
            realRoot = await fs.promises.realpath(resolvedRoot);
        }
        catch (error) {
            if (!isEnoent(error))
                throw error;
            await fs.promises.mkdir(resolvedRoot, { recursive: true, mode: 0o700 });
            realRoot = await fs.promises.realpath(resolvedRoot);
        }
        realParent = realRoot;
    }
    else {
        const [rootRes, parentRes] = await Promise.all([
            fs.promises.realpath(resolvedRoot).catch((error) => {
                if (isEnoent(error))
                    return null;
                throw error;
            }),
            fs.promises.realpath(parentDir).catch((error) => {
                if (isEnoent(error))
                    return null;
                throw error;
            }),
        ]);
        if (rootRes === null) {
            await fs.promises.mkdir(resolvedRoot, { recursive: true, mode: 0o700 });
            realRoot = await fs.promises.realpath(resolvedRoot);
        }
        else {
            realRoot = rootRes;
        }
        realParent = parentRes;
    }
    if (realParent === null) {
        await assertAncestorsWithinRoot(localPath, realRoot, parentDir, 'write', filePath);
        await fs.promises.mkdir(parentDir, { recursive: true, mode: 0o700 });
        realParent = await fs.promises.realpath(parentDir);
    }
    if (!(0, path_safety_1.isPathWithin)(realRoot, realParent)) {
        throw new Error(`Refusing to write outside storage root: ${filePath}`);
    }
    return path.join(realParent, path.basename(fullPath));
}
async function putLocalFile(localPath, filePath, data) {
    const targetPath = await resolveLocalWriteTarget(localPath, filePath);
    if (O_NOFOLLOW !== 0) {
        try {
            await fs.promises.writeFile(targetPath, data, { mode: 0o600, flag: NOFOLLOW_WRITE_FLAGS });
            return;
        }
        catch (error) {
            const code = error?.code;
            if (code === 'ELOOP' || code === 'EMLINK') {
                throw new Error(`Refusing to write through symbolic link: ${filePath}`, { cause: error });
            }
            throw error;
        }
    }
    let targetStat = null;
    try {
        targetStat = await fs.promises.lstat(targetPath);
    }
    catch (error) {
        if (!isEnoent(error))
            throw error;
    }
    if (targetStat?.isSymbolicLink()) {
        throw new Error(`Refusing to write through symbolic link: ${filePath}`);
    }
    await fs.promises.writeFile(targetPath, data, { mode: 0o600 });
}
async function putLocalStream(localPath, filePath, stream) {
    let handle;
    try {
        const targetPath = await resolveLocalWriteTarget(localPath, filePath);
        if (O_NOFOLLOW !== 0) {
            try {
                handle = await fs.promises.open(targetPath, NOFOLLOW_WRITE_FLAGS, 0o600);
            }
            catch (error) {
                const code = error?.code;
                if (code === 'ELOOP' || code === 'EMLINK') {
                    throw new Error(`Refusing to write through symbolic link: ${filePath}`, { cause: error });
                }
                throw error;
            }
        }
        else {
            let targetStat = null;
            try {
                targetStat = await fs.promises.lstat(targetPath);
            }
            catch (error) {
                if (!isEnoent(error))
                    throw error;
            }
            if (targetStat?.isSymbolicLink()) {
                throw new Error(`Refusing to write through symbolic link: ${filePath}`);
            }
            handle = await fs.promises.open(targetPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC, 0o600);
        }
        await (0, promises_1.pipeline)(stream, handle.createWriteStream());
    }
    catch (error) {
        stream.destroy();
        throw error;
    }
    finally {
        await handle?.close().catch(() => undefined);
    }
}
async function deleteLocalFile(localPath, filePath) {
    if (!(0, path_safety_1.isPathWithin)(localPath, filePath)) {
        throw new Error(`Refusing to delete outside storage root: ${filePath}`);
    }
    const resolvedRoot = path.resolve(localPath);
    const fullPath = path.resolve(resolvedRoot, filePath);
    if (fullPath === resolvedRoot) {
        throw new Error(`Refusing to delete outside storage root: ${filePath}`);
    }
    const parentDir = path.dirname(fullPath);
    let realRoot;
    let realParent;
    if (parentDir === resolvedRoot) {
        try {
            realRoot = await fs.promises.realpath(resolvedRoot);
        }
        catch (error) {
            if (isEnoent(error))
                return;
            throw error;
        }
        realParent = realRoot;
    }
    else {
        const [rootRes, parentRes] = await Promise.all([
            fs.promises.realpath(resolvedRoot).catch((error) => {
                if (isEnoent(error))
                    return null;
                throw error;
            }),
            fs.promises.realpath(parentDir).catch((error) => {
                if (isEnoent(error))
                    return null;
                throw error;
            }),
        ]);
        if (rootRes === null)
            return;
        if (parentRes === null) {
            await assertAncestorsWithinRoot(localPath, rootRes, parentDir, 'delete', filePath);
            return;
        }
        realRoot = rootRes;
        realParent = parentRes;
    }
    if (!(0, path_safety_1.isPathWithin)(realRoot, realParent)) {
        throw new Error(`Refusing to delete outside storage root: ${filePath}`);
    }
    const targetPath = path.join(realParent, path.basename(fullPath));
    let targetStat;
    try {
        targetStat = await fs.promises.lstat(targetPath);
    }
    catch (error) {
        if (isEnoent(error))
            return;
        throw error;
    }
    if (targetStat.isSymbolicLink()) {
        let realTarget = null;
        try {
            realTarget = await fs.promises.realpath(targetPath);
        }
        catch (error) {
            if (!isEnoent(error))
                throw error;
        }
        if (realTarget !== null) {
            if (!(0, path_safety_1.isPathWithin)(realRoot, realTarget)) {
                throw new Error(`Refusing to delete outside storage root: ${filePath}`);
            }
        }
        else {
            const linkTarget = await fs.promises.readlink(targetPath);
            const resolvedTarget = await resolvePathLeftToRight(realParent, linkTarget);
            if (!(0, path_safety_1.isPathWithin)(realRoot, resolvedTarget)) {
                throw new Error(`Refusing to delete outside storage root: ${filePath}`);
            }
        }
        if (/[/\\]$/.test(filePath)) {
            throw new Error(`Refusing to delete through symbolic link: ${filePath}`);
        }
    }
    try {
        await fs.promises.unlink(targetPath);
    }
    catch (error) {
        if (!isEnoent(error))
            throw error;
    }
}
//# sourceMappingURL=storage-local-files.js.map