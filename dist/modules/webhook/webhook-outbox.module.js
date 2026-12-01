"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.WebhookOutboxModule = void 0;
const common_1 = require("@nestjs/common");
const typeorm_1 = require("@nestjs/typeorm");
const webhook_outbox_event_entity_1 = require("./entities/webhook-outbox-event.entity");
const webhook_outbox_service_1 = require("./webhook-outbox.service");
const recovery_journal_1 = require("../../common/utils/recovery-journal");
let WebhookOutboxModule = class WebhookOutboxModule {
};
exports.WebhookOutboxModule = WebhookOutboxModule;
exports.WebhookOutboxModule = WebhookOutboxModule = __decorate([
    (0, common_1.Module)({
        imports: [typeorm_1.TypeOrmModule.forFeature([webhook_outbox_event_entity_1.WebhookOutboxEvent], 'data')],
        providers: [webhook_outbox_service_1.WebhookOutboxService, { provide: recovery_journal_1.RecoveryJournal, useFactory: () => new recovery_journal_1.RecoveryJournal() }],
        exports: [webhook_outbox_service_1.WebhookOutboxService, recovery_journal_1.RecoveryJournal],
    })
], WebhookOutboxModule);
//# sourceMappingURL=webhook-outbox.module.js.map