"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.markConnectFailures = markConnectFailures;
exports.isDatabaseError = isDatabaseError;
exports.isUniqueViolation = isUniqueViolation;
exports.isMissingTableError = isMissingTableError;
exports.isTransientDbError = isTransientDbError;
const pg_1 = require("pg");
const typeorm_1 = require("typeorm");
function isNamedError(err, name) {
    return typeof err === 'object' && err !== null && err.name === name;
}
function isQueryFailedErrorLike(err) {
    return err instanceof typeorm_1.QueryFailedError || isNamedError(err, 'QueryFailedError');
}
const connectFailures = new WeakSet();
function markConnectFailures(dataSource) {
    const driver = dataSource.driver;
    const obtain = driver.obtainMasterConnection.bind(driver);
    driver.obtainMasterConnection = () => obtain().catch((error) => {
        if (typeof error === 'object' && error !== null)
            connectFailures.add(error);
        throw error;
    });
}
function isDatabaseError(err) {
    return isQueryFailedErrorLike(err) || err instanceof pg_1.DatabaseError || connectFailures.has(err);
}
function isUniqueViolation(err) {
    if (err == null || typeof err !== 'object')
        return false;
    const e = err;
    const code = e.driverError?.code ?? e.code;
    if (code === '23505')
        return true;
    if (code === 'SQLITE_CONSTRAINT_UNIQUE' || code === 'SQLITE_CONSTRAINT_PRIMARYKEY')
        return true;
    if (code != null && code !== 'SQLITE_CONSTRAINT')
        return false;
    const message = e.driverError?.message ?? e.message ?? '';
    return /UNIQUE constraint failed/i.test(message);
}
function isMissingTableError(err) {
    if (isQueryFailedErrorLike(err)) {
        const driver = err.driverError;
        if (driver?.code === '42P01')
            return true;
        const message = `${driver?.message ?? ''} ${err.message ?? ''}`;
        return /no such table/i.test(message);
    }
    return isNamedError(err, 'SqliteError') && /no such table/i.test(err.message ?? '');
}
const TRANSIENT_DB_CODES = new Set(['SQLITE_BUSY', 'SQLITE_LOCKED', '57P01', '57P03', '53300']);
const UNREACHABLE_HOST_CODES = new Set([
    'ENOTFOUND',
    'EAI_AGAIN',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'EHOSTDOWN',
    'ENETDOWN',
    'ECONNABORTED',
    'EPIPE',
]);
function isTransientDbError(err) {
    if (err == null || typeof err !== 'object' || isUniqueViolation(err))
        return false;
    const e = err;
    const code = e.driverError?.code ?? e.code;
    if (typeof code === 'string' && TRANSIENT_DB_CODES.has(code))
        return true;
    if (typeof code === 'string' &&
        UNREACHABLE_HOST_CODES.has(code) &&
        (isQueryFailedErrorLike(err) || connectFailures.has(err)))
        return true;
    return /connection|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|terminating connection|timeout exceeded when trying to connect/i.test(typeof e.message === 'string' ? e.message : '');
}
//# sourceMappingURL=db-errors.js.map