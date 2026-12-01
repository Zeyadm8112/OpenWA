"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EnginePageReloadingError = exports.PAGE_RELOADING_RETRY_AFTER_SECONDS = exports.ENGINE_PAGE_RELOADING = exports.PAGE_RELOADING_MESSAGE = void 0;
const engine_not_ready_error_1 = require("./engine-not-ready.error");
exports.PAGE_RELOADING_MESSAGE = 'WhatsApp Web is reloading its page and the session is re-injecting. Retry every few seconds: ' +
    'this can last a few minutes.';
exports.ENGINE_PAGE_RELOADING = 'ENGINE_PAGE_RELOADING';
exports.PAGE_RELOADING_RETRY_AFTER_SECONDS = 5;
class EnginePageReloadingError extends engine_not_ready_error_1.EngineNotReadyError {
    constructor() {
        super({
            statusCode: 409,
            error: 'Conflict',
            message: exports.PAGE_RELOADING_MESSAGE,
            code: exports.ENGINE_PAGE_RELOADING,
            retryAfterSeconds: exports.PAGE_RELOADING_RETRY_AFTER_SECONDS,
        });
    }
}
exports.EnginePageReloadingError = EnginePageReloadingError;
//# sourceMappingURL=engine-page-reloading.error.js.map