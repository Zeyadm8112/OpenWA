"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BAILEYS_QUERY_BUDGET_MS = void 0;
exports.withQueryDeadline = withQueryDeadline;
exports.guardLookup = guardLookup;
exports.confirmedWrite = confirmedWrite;
const common_1 = require("@nestjs/common");
const engine_throttled_error_1 = require("../../common/errors/engine-throttled.error");
const engine_transport_error_1 = require("../../common/errors/engine-transport.error");
async function withQueryDeadline(work, timeoutMs, detail) {
    let timer;
    work.catch(() => undefined);
    try {
        return await Promise.race([
            work,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new engine_transport_error_1.EngineTransportError(detail)), Math.max(0, timeoutMs));
                timer.unref?.();
            }),
        ]);
    }
    catch (error) {
        const boom = error;
        if (typeof error === 'number' || (boom?.isBoom === true && boom.output?.statusCode === 428 && !boom.data)) {
            throw new engine_transport_error_1.EngineTransportError(`The connection to WhatsApp closed${typeof error === 'number' ? ` (code ${error})` : ''} before it answered`);
        }
        throw error;
    }
    finally {
        clearTimeout(timer);
    }
}
async function guardLookup(work, operation) {
    try {
        return await work;
    }
    catch (error) {
        if (error instanceof common_1.HttpException)
            throw error;
        const code = error?.data;
        if (code === 429)
            throw new engine_throttled_error_1.EngineThrottledError(`${operation} was rate-limited by WhatsApp (code 429)`);
        throw new engine_transport_error_1.EngineTransportError(`${operation} could not be answered by WhatsApp${typeof code === 'number' ? ` (code ${code})` : ''}`);
    }
}
function confirmedWrite(work, timeoutMs, operation) {
    return withQueryDeadline(work, timeoutMs, `WhatsApp did not confirm ${operation} in time`);
}
exports.BAILEYS_QUERY_BUDGET_MS = 30_000;
//# sourceMappingURL=baileys-query-deadline.js.map