"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.DatabaseUnavailableFilter = exports.DATABASE_UNAVAILABLE_MESSAGE = void 0;
exports.markAfterEffect = markAfterEffect;
const common_1 = require("@nestjs/common");
const core_1 = require("@nestjs/core");
const engine_send_failure_1 = require("../errors/engine-send-failure");
const logger_service_1 = require("../services/logger.service");
const db_errors_1 = require("../utils/db-errors");
const recovery_queue_1 = require("../utils/recovery-queue");
exports.DATABASE_UNAVAILABLE_MESSAGE = 'The database could not serve the request; retry later. A write may already have taken effect: check before repeating it.';
const afterEffect = new WeakSet();
function isRejectedStatement(error) {
    const e = error;
    const code = e.driverError?.code ?? e.code ?? '';
    if (code.startsWith('SQLITE_'))
        return !(0, recovery_queue_1.isDatabaseUnavailable)({ code });
    return /^(22|23|42)/.test(code);
}
function markAfterEffect(error) {
    if (typeof error === 'object' && error !== null)
        afterEffect.add(error);
    return error;
}
let DatabaseUnavailableFilter = class DatabaseUnavailableFilter extends core_1.BaseExceptionFilter {
    logger = (0, logger_service_1.createLogger)('DatabaseUnavailableFilter');
    catch(exception, host) {
        if (!(0, db_errors_1.isDatabaseError)(exception) ||
            !(0, recovery_queue_1.isDatabaseUnavailable)(exception) ||
            isRejectedStatement(exception) ||
            (0, engine_send_failure_1.isEngineSendFailure)(exception) ||
            afterEffect.has(exception)) {
            super.catch(exception, host);
            return;
        }
        const request = host.switchToHttp().getRequest();
        this.logger.warn('The database could not serve a request', {
            method: request.method,
            path: request.path,
            error: String(exception.message),
            action: 'request_database_unavailable',
        });
        super.catch(new common_1.ServiceUnavailableException(exports.DATABASE_UNAVAILABLE_MESSAGE), host);
    }
};
exports.DatabaseUnavailableFilter = DatabaseUnavailableFilter;
exports.DatabaseUnavailableFilter = DatabaseUnavailableFilter = __decorate([
    (0, common_1.Catch)()
], DatabaseUnavailableFilter);
//# sourceMappingURL=database-unavailable.filter.js.map