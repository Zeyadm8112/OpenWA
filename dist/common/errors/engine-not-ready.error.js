"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EngineNotReadyError = void 0;
const common_1 = require("@nestjs/common");
class EngineNotReadyError extends common_1.ConflictException {
    constructor(response = 'Session is not connected. The WhatsApp client is not ready.') {
        super(response);
    }
}
exports.EngineNotReadyError = EngineNotReadyError;
//# sourceMappingURL=engine-not-ready.error.js.map