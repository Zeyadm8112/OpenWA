"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveSqliteJournalMode = resolveSqliteJournalMode;
exports.parseStrictSqliteJournalMode = parseStrictSqliteJournalMode;
exports.createSqlitePrepareDatabase = createSqlitePrepareDatabase;
const logger_service_1 = require("../common/services/logger.service");
const sqlite_file_permissions_1 = require("./sqlite-file-permissions");
const logger = (0, logger_service_1.createLogger)('SqlitePragmas');
const WAL_SIZE_LIMIT_BYTES = 64 * 1024 * 1024;
function resolveSqliteJournalMode(raw) {
    return raw === 'DELETE' ? 'DELETE' : 'WAL';
}
function parseStrictSqliteJournalMode(raw) {
    if (raw === undefined || raw.trim() === '')
        return 'WAL';
    if (raw === 'WAL' || raw === 'DELETE')
        return raw;
    throw new Error(`SQLITE_JOURNAL_MODE must be one of "WAL", "DELETE" (got ${JSON.stringify(raw)})`);
}
function createSqlitePrepareDatabase(dbPath, journalMode = 'WAL') {
    return (db) => {
        if (dbPath.trim() === ':memory:')
            return;
        (0, sqlite_file_permissions_1.tightenSqliteFilePermissions)([dbPath], message => logger.warn(message));
        if (journalMode === 'WAL') {
            const mode = String(db.pragma('journal_mode = WAL', { simple: true }));
            const inWal = mode.toLowerCase() === 'wal';
            if (!inWal) {
                logger.warn(`SQLite kept journal mode "${mode}" for ${dbPath} instead of WAL; ` +
                    'set SQLITE_JOURNAL_MODE=DELETE when the database is on a filesystem without WAL support');
            }
            db.pragma(`synchronous = ${inWal ? 'NORMAL' : 'FULL'}`);
            db.pragma(`journal_size_limit = ${WAL_SIZE_LIMIT_BYTES}`);
        }
        else {
            db.pragma('journal_mode = DELETE');
            db.pragma('synchronous = FULL');
        }
    };
}
//# sourceMappingURL=sqlite-pragmas.js.map