"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.BrowserSession = void 0;
const typeorm_1 = require("typeorm");
let BrowserSession = class BrowserSession {
    id;
    tokenHash;
    apiKeyId;
    createdAt;
    expiresAt;
    revokedAt;
};
exports.BrowserSession = BrowserSession;
__decorate([
    (0, typeorm_1.PrimaryGeneratedColumn)('uuid'),
    __metadata("design:type", String)
], BrowserSession.prototype, "id", void 0);
__decorate([
    (0, typeorm_1.Column)({ type: 'varchar', length: 64 }),
    __metadata("design:type", String)
], BrowserSession.prototype, "tokenHash", void 0);
__decorate([
    (0, typeorm_1.Column)({ type: 'varchar', length: 36 }),
    __metadata("design:type", String)
], BrowserSession.prototype, "apiKeyId", void 0);
__decorate([
    (0, typeorm_1.CreateDateColumn)(),
    __metadata("design:type", Date)
], BrowserSession.prototype, "createdAt", void 0);
__decorate([
    (0, typeorm_1.Column)({ type: 'datetime' }),
    __metadata("design:type", Date)
], BrowserSession.prototype, "expiresAt", void 0);
__decorate([
    (0, typeorm_1.Column)({ type: 'datetime', nullable: true }),
    __metadata("design:type", Object)
], BrowserSession.prototype, "revokedAt", void 0);
exports.BrowserSession = BrowserSession = __decorate([
    (0, typeorm_1.Entity)('browser_sessions'),
    (0, typeorm_1.Index)('UQ_browser_sessions_tokenHash', ['tokenHash'], { unique: true }),
    (0, typeorm_1.Index)('IDX_browser_sessions_apiKeyId', ['apiKeyId']),
    (0, typeorm_1.Index)('IDX_browser_sessions_expiresAt', ['expiresAt'])
], BrowserSession);
//# sourceMappingURL=browser-session.entity.js.map