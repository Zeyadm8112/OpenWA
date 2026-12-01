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
exports.SendIdempotencyInterceptor = exports.IDEMPOTENT_REPLAYED_HEADER = exports.IDEMPOTENCY_KEY_HEADER = exports.sendFailureProvesNothingSent = void 0;
const common_1 = require("@nestjs/common");
const rxjs_1 = require("rxjs");
const run_idempotent_send_1 = require("./run-idempotent-send");
const send_idempotency_service_1 = require("./send-idempotency.service");
const body_width_1 = require("../../../common/validation/body-width");
var run_idempotent_send_2 = require("./run-idempotent-send");
Object.defineProperty(exports, "sendFailureProvesNothingSent", { enumerable: true, get: function () { return run_idempotent_send_2.sendFailureProvesNothingSent; } });
exports.IDEMPOTENCY_KEY_HEADER = 'idempotency-key';
exports.IDEMPOTENT_REPLAYED_HEADER = 'idempotent-replayed';
let SendIdempotencyInterceptor = class SendIdempotencyInterceptor {
    store;
    constructor(store) {
        this.store = store;
    }
    async intercept(context, next) {
        if (context.getType() !== 'http')
            return next.handle();
        const request = context.switchToHttp().getRequest();
        const raw = request.headers[exports.IDEMPOTENCY_KEY_HEADER];
        if (raw === undefined)
            return next.handle();
        const key = Array.isArray(raw) ? undefined : raw;
        if (key === undefined || !(0, send_idempotency_service_1.isValidIdempotencyKey)(key)) {
            throw new common_1.BadRequestException({
                statusCode: 400,
                error: 'Bad Request',
                message: 'Idempotency-Key must be one value of 1-255 visible ASCII characters.',
                code: 'IDEMPOTENCY_KEY_INVALID',
            });
        }
        const exceeded = (0, body_width_1.exceededBodyWidth)(request.body);
        if (exceeded) {
            throw new common_1.BadRequestException(body_width_1.BODY_WIDTH_MESSAGES[exceeded]);
        }
        const sessionId = String(request.params.sessionId ?? '');
        const claim = await (0, run_idempotent_send_1.claimIdempotentSend)(this.store, {
            sessionId,
            key,
            route: context.getHandler().name,
            body: request.body,
        });
        switch (claim.kind) {
            case 'unclaimed':
                return next.handle();
            case 'replay':
                context.switchToHttp().getResponse().setHeader(exports.IDEMPOTENT_REPLAYED_HEADER, 'true');
                return (0, rxjs_1.of)(claim.body);
            case 'claimed':
                return (0, rxjs_1.from)((0, run_idempotent_send_1.runClaimedSend)(this.store, claim.id, () => (0, rxjs_1.lastValueFrom)(next.handle())));
        }
    }
};
exports.SendIdempotencyInterceptor = SendIdempotencyInterceptor;
exports.SendIdempotencyInterceptor = SendIdempotencyInterceptor = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [send_idempotency_service_1.SendIdempotencyService])
], SendIdempotencyInterceptor);
//# sourceMappingURL=send-idempotency.interceptor.js.map