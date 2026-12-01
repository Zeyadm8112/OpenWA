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
exports.ExportSnapshotNoRoomException = void 0;
exports.openExportSnapshot = openExportSnapshot;
exports.sweepExportSnapshotCopies = sweepExportSnapshotCopies;
const fs = __importStar(require("node:fs"));
const os = __importStar(require("node:os"));
const path = __importStar(require("node:path"));
const node_crypto_1 = require("node:crypto");
const promises_1 = require("node:timers/promises");
const common_1 = require("@nestjs/common");
const COPY_PREFIX = 'openwa-export-snapshot-';
const COPY_FILE = /^openwa-export-snapshot-[0-9a-f-]{36}\.sqlite(-journal)?$/;
const COPY_PAGES_PER_STEP = 2048;
const COPY_ALL_PAGES = 0x7fffffff;
const COPY_RETRY_MS = 50;
const COPY_HEADROOM_MIN_BYTES = 256 * 1024 * 1024;
const copyHeadroomBytes = (databaseBytes) => Math.max(Math.ceil(databaseBytes / 10), COPY_HEADROOM_MIN_BYTES);
class ExportSnapshotNoRoomException extends common_1.HttpException {
    constructor(directory, neededBytes, freeBytes) {
        super({
            statusCode: common_1.HttpStatus.INSUFFICIENT_STORAGE,
            error: 'Insufficient Storage',
            message: `The export reads from a copy of the database, which needs ${neededBytes} bytes in ${directory} and ` +
                `leaves ${copyHeadroomBytes(neededBytes)} more free there for the database to go on writing` +
                (freeBytes === undefined ? ', and could not be written there' : `, where ${freeBytes} are free`) +
                '. Free that much space, or back the database up with scripts/backup.sh instead.',
            code: 'EXPORT_NO_ROOM_FOR_SNAPSHOT',
        }, common_1.HttpStatus.INSUFFICIENT_STORAGE);
    }
}
exports.ExportSnapshotNoRoomException = ExportSnapshotNoRoomException;
const sharedConnection = (dataSource) => dataSource.driver.databaseConnection;
const copyDirectory = (shared) => (shared.memory ? os.tmpdir() : path.dirname(shared.name));
function removeCopy(file) {
    fs.rmSync(file, { force: true });
    fs.rmSync(`${file}-journal`, { force: true });
}
const CLOSED_MESSAGE = 'The export snapshot was closed while it was being read';
function sqliteSnapshot(handle, at, release) {
    const scans = new Set();
    let closed = false;
    return {
        at,
        failedStatementAborts: false,
        placeholder: () => '?',
        async query(sql, params = []) {
            if (closed)
                throw new Error(CLOSED_MESSAGE);
            const rows = handle.prepare(sql).all(...params);
            await (0, promises_1.setImmediate)();
            return rows;
        },
        scan(sql, rows) {
            return Promise.resolve().then(() => {
                const iterator = handle.prepare(sql).iterate();
                scans.add(iterator);
                return (async function* () {
                    try {
                        for (;;) {
                            const batch = [];
                            while (batch.length < rows) {
                                const step = iterator.next();
                                if (step.done)
                                    break;
                                batch.push(step.value);
                            }
                            if (closed)
                                throw new Error(CLOSED_MESSAGE);
                            if (batch.length > 0)
                                yield batch;
                            if (batch.length < rows)
                                return;
                            await (0, promises_1.setImmediate)();
                        }
                    }
                    finally {
                        scans.delete(iterator);
                        iterator.return?.();
                    }
                })();
            });
        },
        close() {
            closed = true;
            for (const iterator of scans)
                iterator.return?.();
            scans.clear();
            release();
            return Promise.resolve();
        },
    };
}
function openWalReader(shared) {
    const handle = new shared.constructor(shared.name, { readonly: true, fileMustExist: true });
    try {
        handle.exec('BEGIN');
        handle.prepare('SELECT COUNT(*) FROM sqlite_master').all();
    }
    catch (error) {
        handle.close();
        throw error;
    }
    return sqliteSnapshot(handle, new Date(), () => handle.close());
}
async function openCopy(shared, signal) {
    const directory = copyDirectory(shared);
    const neededBytes = Number(shared.pragma('page_count', { simple: true })) * Number(shared.pragma('page_size', { simple: true }));
    const room = await fs.promises.statfs(directory).catch(() => undefined);
    if (room && room.bavail * room.bsize < neededBytes + copyHeadroomBytes(neededBytes)) {
        throw new ExportSnapshotNoRoomException(directory, neededBytes, room.bavail * room.bsize);
    }
    const file = path.join(directory, `${COPY_PREFIX}${(0, node_crypto_1.randomUUID)()}.sqlite`);
    let handle;
    try {
        fs.closeSync(fs.openSync(file, 'wx', 0o600));
        for (;;) {
            const copied = (await shared.backup(file, {
                progress: () => {
                    signal?.throwIfAborted();
                    return shared.memory ? COPY_ALL_PAGES : COPY_PAGES_PER_STEP;
                },
            }));
            if (copied.totalPages > 0 || neededBytes === 0)
                break;
            await (0, promises_1.setTimeout)(COPY_RETRY_MS, undefined, { signal }).catch(() => undefined);
            signal?.throwIfAborted();
        }
    }
    catch (error) {
        removeCopy(file);
        const code = error?.code;
        if (code === 'SQLITE_FULL' || code === 'ENOSPC' || code === 'EDQUOT' || code === 'EROFS' || code === 'EACCES') {
            throw new ExportSnapshotNoRoomException(directory, neededBytes);
        }
        throw error;
    }
    const at = new Date();
    try {
        handle = new shared.constructor(file, { readonly: true, fileMustExist: true });
    }
    catch (error) {
        removeCopy(file);
        throw error;
    }
    return sqliteSnapshot(handle, at, () => {
        handle.close();
        removeCopy(file);
    });
}
async function openPostgresSnapshot(dataSource) {
    const runner = dataSource.createQueryRunner();
    await runner.connect();
    const release = async () => {
        if (runner.isTransactionActive)
            await runner.rollbackTransaction().catch(() => undefined);
        await runner.release();
    };
    try {
        await runner.startTransaction('REPEATABLE READ');
        await runner.query('SET TRANSACTION READ ONLY');
        await runner.query('SET LOCAL statement_timeout = 0');
        await runner.query('SET LOCAL synchronize_seqscans = off');
        await runner.query('SELECT 1');
    }
    catch (error) {
        await release();
        throw error;
    }
    const at = new Date();
    let cursors = 0;
    return {
        at,
        failedStatementAborts: true,
        placeholder: position => `$${position}`,
        query: (sql, params) => runner.query(sql, params),
        async scan(sql, rows) {
            const cursor = `infra_export_cursor_${++cursors}`;
            await runner.query(`DECLARE ${cursor} NO SCROLL CURSOR FOR ${sql}`);
            return (async function* () {
                try {
                    for (;;) {
                        const batch = (await runner.query(`FETCH FORWARD ${rows} FROM ${cursor}`));
                        if (batch.length > 0)
                            yield batch;
                        if (batch.length < rows)
                            return;
                    }
                }
                finally {
                    await runner.query(`CLOSE ${cursor}`).catch(() => undefined);
                }
            })();
        },
        async close(completed) {
            try {
                if (completed)
                    await runner.commitTransaction();
            }
            finally {
                await release();
            }
        },
    };
}
async function openExportSnapshot(dataSource, signal) {
    signal?.throwIfAborted();
    if (dataSource.options.type === 'postgres')
        return openPostgresSnapshot(dataSource);
    const shared = sharedConnection(dataSource);
    const walFile = !shared.memory && shared.pragma('journal_mode', { simple: true }) === 'wal';
    return walFile ? openWalReader(shared) : openCopy(shared, signal);
}
async function sweepExportSnapshotCopies(dataSource, logger) {
    if (dataSource.options.type === 'postgres')
        return;
    const shared = sharedConnection(dataSource);
    if (shared.memory)
        return;
    const directory = copyDirectory(shared);
    const names = await fs.promises.readdir(directory).catch(() => []);
    for (const name of names.filter(candidate => COPY_FILE.test(candidate))) {
        try {
            await fs.promises.unlink(path.join(directory, name));
            logger.log('Removed a database copy left by an unfinished export', { file: name });
        }
        catch (error) {
            logger.warn('Could not remove a database copy left by an unfinished export', {
                file: name,
                error: String(error),
            });
        }
    }
}
//# sourceMappingURL=export-snapshot.js.map