"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SessionIdPipe = exports.MAX_SESSION_ID_LENGTH = void 0;
exports.sessionNotFound = sessionNotFound;
const common_1 = require("@nestjs/common");
const class_validator_1 = require("class-validator");
const path_safety_1 = require("../../common/utils/path-safety");
exports.MAX_SESSION_ID_LENGTH = 128;
let SessionIdPipe = class SessionIdPipe {
    transform(value) {
        if (!(0, path_safety_1.isSafeSessionName)(value) || value.length > exports.MAX_SESSION_ID_LENGTH) {
            throw new common_1.BadRequestException(`Validation failed (a session id of letters, digits and hyphens, at most ${exports.MAX_SESSION_ID_LENGTH} characters, is expected)`);
        }
        return value;
    }
};
exports.SessionIdPipe = SessionIdPipe;
exports.SessionIdPipe = SessionIdPipe = __decorate([
    (0, common_1.Injectable)()
], SessionIdPipe);
function sessionNotFound(id) {
    const hint = (0, class_validator_1.isUUID)(id) ? '' : '; session routes take the session id, not its name';
    return new common_1.NotFoundException(`Session with id '${id}' not found${hint}`);
}
//# sourceMappingURL=session-id.pipe.js.map