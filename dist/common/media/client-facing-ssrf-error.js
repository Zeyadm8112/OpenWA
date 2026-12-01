"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.logSsrfRefusal = logSsrfRefusal;
exports.clientFacingSsrfError = clientFacingSsrfError;
const common_1 = require("@nestjs/common");
const engine_not_sent_error_1 = require("../errors/engine-not-sent.error");
const ssrf_guard_1 = require("../security/ssrf-guard");
const logger_service_1 = require("../services/logger.service");
const logger = (0, logger_service_1.createLogger)('RemoteMedia');
function logSsrfRefusal(error) {
    logger.warn(`Outbound media fetch blocked by SSRF guard: ${error.message}`);
}
function clientFacingSsrfError(error) {
    if (!(error instanceof ssrf_guard_1.SsrfBlockedError))
        return error;
    logSsrfRefusal(error);
    return (0, engine_not_sent_error_1.markNothingSent)(new common_1.BadRequestException(ssrf_guard_1.SSRF_BLOCKED_CLIENT_MESSAGE));
}
//# sourceMappingURL=client-facing-ssrf-error.js.map