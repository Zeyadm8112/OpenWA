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
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.WebhookController = void 0;
const node_util_1 = require("node:util");
const common_1 = require("@nestjs/common");
const swagger_1 = require("@nestjs/swagger");
const webhook_service_1 = require("./webhook.service");
const dto_1 = require("./dto");
const auth_decorators_1 = require("../auth/decorators/auth.decorators");
const api_key_permissions_1 = require("../auth/api-key-permissions");
const api_key_entity_1 = require("../auth/entities/api-key.entity");
const audit_service_1 = require("../audit/audit.service");
const audit_log_entity_1 = require("../audit/entities/audit-log.entity");
const UPDATABLE_FIELDS = ['url', 'events', 'secret', 'headers', 'filters', 'active', 'retryCount'];
function urlHost(url) {
    try {
        return new URL(url).host;
    }
    catch {
        return 'unknown';
    }
}
function describeWebhook(webhook) {
    return { webhookId: webhook.id, urlHost: urlHost(webhook.url), events: webhook.events, active: webhook.active };
}
let WebhookController = class WebhookController {
    webhookService;
    audit;
    constructor(webhookService, audit) {
        this.webhookService = webhookService;
        this.audit = audit;
    }
    assertEventsAllowed(apiKey, events) {
        if (!apiKey)
            return;
        const expanded = events.includes('*') ? dto_1.WEBHOOK_EVENTS : events;
        for (const event of expanded) {
            const blocked = (0, api_key_permissions_1.eventCapabilities)(event).find(capability => (0, api_key_permissions_1.isCapabilityDenied)(apiKey, capability));
            if (blocked) {
                throw new common_1.ForbiddenException(`API key is blocked from webhook event ${event} (${blocked})`);
            }
        }
    }
    record(action, sessionId, apiKey, metadata) {
        void this.audit.logInfo(action, { apiKey, sessionId, metadata });
    }
    async create(sessionId, dto, apiKey) {
        this.assertEventsAllowed(apiKey, dto.events ?? ['message.received']);
        const webhook = await this.webhookService.create(sessionId, dto);
        this.record(audit_log_entity_1.AuditAction.WEBHOOK_CREATED, sessionId, apiKey, describeWebhook(webhook));
        return dto_1.WebhookResponseDto.fromEntity(webhook);
    }
    async findBySession(sessionId) {
        return dto_1.WebhookResponseDto.fromEntities(await this.webhookService.findBySession(sessionId));
    }
    async findOne(sessionId, id) {
        return dto_1.WebhookResponseDto.fromEntity(await this.webhookService.findOne(sessionId, id));
    }
    async update(sessionId, id, dto, apiKey) {
        const before = await this.webhookService.findOne(sessionId, id);
        this.assertEventsAllowed(apiKey, dto.events ?? before.events);
        const after = await this.webhookService.update(sessionId, id, dto);
        const changed = UPDATABLE_FIELDS.filter(field => !(0, node_util_1.isDeepStrictEqual)(before[field], after[field]));
        if (changed.length > 0) {
            this.record(audit_log_entity_1.AuditAction.WEBHOOK_UPDATED, sessionId, apiKey, {
                ...describeWebhook(after),
                changed,
                ...(changed.includes('url') ? { previousUrlHost: urlHost(before.url) } : {}),
            });
        }
        return dto_1.WebhookResponseDto.fromEntity(after);
    }
    async test(sessionId, id) {
        return this.webhookService.test(sessionId, id);
    }
    async delete(sessionId, id, apiKey) {
        const webhook = await this.webhookService.findOne(sessionId, id);
        await this.webhookService.delete(sessionId, id);
        this.record(audit_log_entity_1.AuditAction.WEBHOOK_DELETED, sessionId, apiKey, describeWebhook(webhook));
    }
};
exports.WebhookController = WebhookController;
__decorate([
    (0, auth_decorators_1.Capability)(api_key_permissions_1.ApiKeyCapability.WEBHOOKS_WRITE, api_key_permissions_1.ApiKeyCapability.MESSAGES_READ),
    (0, common_1.Post)(),
    (0, auth_decorators_1.RequireRole)(api_key_entity_1.ApiKeyRole.OPERATOR),
    (0, swagger_1.ApiOperation)({ summary: 'Create a webhook for the session' }),
    (0, swagger_1.ApiParam)({ name: 'sessionId', description: 'Session ID' }),
    (0, swagger_1.ApiResponse)({
        status: 201,
        description: 'Webhook created',
        type: dto_1.WebhookResponseDto,
    }),
    (0, swagger_1.ApiResponse)({
        status: 400,
        description: 'Invalid body, the URL embeds credentials or is blocked by the SSRF policy, or the per-session webhook limit is reached',
    }),
    (0, swagger_1.ApiResponse)({ status: 404, description: 'Session not found' }),
    __param(0, (0, common_1.Param)('sessionId')),
    __param(1, (0, common_1.Body)()),
    __param(2, (0, auth_decorators_1.CurrentApiKey)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String, dto_1.CreateWebhookDto,
        api_key_entity_1.ApiKey]),
    __metadata("design:returntype", Promise)
], WebhookController.prototype, "create", null);
__decorate([
    (0, auth_decorators_1.Capability)(api_key_permissions_1.ApiKeyCapability.WEBHOOKS_READ),
    (0, common_1.Get)(),
    (0, auth_decorators_1.RequireRole)(api_key_entity_1.ApiKeyRole.OPERATOR),
    (0, swagger_1.ApiOperation)({ summary: 'List all webhooks for a session' }),
    (0, swagger_1.ApiParam)({ name: 'sessionId', description: 'Session ID' }),
    (0, swagger_1.ApiResponse)({
        status: 200,
        description: 'List of webhooks',
        type: [dto_1.WebhookResponseDto],
    }),
    __param(0, (0, common_1.Param)('sessionId')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String]),
    __metadata("design:returntype", Promise)
], WebhookController.prototype, "findBySession", null);
__decorate([
    (0, auth_decorators_1.Capability)(api_key_permissions_1.ApiKeyCapability.WEBHOOKS_READ),
    (0, common_1.Get)(':id'),
    (0, auth_decorators_1.RequireRole)(api_key_entity_1.ApiKeyRole.OPERATOR),
    (0, swagger_1.ApiOperation)({ summary: 'Get a webhook by ID' }),
    (0, swagger_1.ApiParam)({ name: 'sessionId', description: 'Session ID' }),
    (0, swagger_1.ApiParam)({ name: 'id', description: 'Webhook ID' }),
    (0, swagger_1.ApiResponse)({
        status: 200,
        description: 'Webhook details',
        type: dto_1.WebhookResponseDto,
    }),
    (0, swagger_1.ApiResponse)({ status: 404, description: 'Webhook not found' }),
    __param(0, (0, common_1.Param)('sessionId')),
    __param(1, (0, common_1.Param)('id')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String, String]),
    __metadata("design:returntype", Promise)
], WebhookController.prototype, "findOne", null);
__decorate([
    (0, auth_decorators_1.Capability)(api_key_permissions_1.ApiKeyCapability.WEBHOOKS_WRITE, api_key_permissions_1.ApiKeyCapability.MESSAGES_READ),
    (0, common_1.Put)(':id'),
    (0, auth_decorators_1.RequireRole)(api_key_entity_1.ApiKeyRole.OPERATOR),
    (0, swagger_1.ApiOperation)({ summary: 'Update a webhook' }),
    (0, swagger_1.ApiParam)({ name: 'sessionId', description: 'Session ID' }),
    (0, swagger_1.ApiParam)({ name: 'id', description: 'Webhook ID' }),
    (0, swagger_1.ApiResponse)({
        status: 200,
        description: 'Webhook updated',
        type: dto_1.WebhookResponseDto,
    }),
    (0, swagger_1.ApiResponse)({
        status: 400,
        description: 'Invalid body, or a changed URL embeds credentials or is blocked by the SSRF policy',
    }),
    (0, swagger_1.ApiResponse)({ status: 404, description: 'Webhook not found' }),
    __param(0, (0, common_1.Param)('sessionId')),
    __param(1, (0, common_1.Param)('id')),
    __param(2, (0, common_1.Body)()),
    __param(3, (0, auth_decorators_1.CurrentApiKey)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String, String, dto_1.UpdateWebhookDto,
        api_key_entity_1.ApiKey]),
    __metadata("design:returntype", Promise)
], WebhookController.prototype, "update", null);
__decorate([
    (0, auth_decorators_1.Capability)(api_key_permissions_1.ApiKeyCapability.WEBHOOKS_WRITE),
    (0, common_1.Post)(':id/test'),
    (0, auth_decorators_1.RequireRole)(api_key_entity_1.ApiKeyRole.OPERATOR),
    (0, common_1.HttpCode)(common_1.HttpStatus.OK),
    (0, swagger_1.ApiOperation)({ summary: 'Test a webhook by sending a test payload' }),
    (0, swagger_1.ApiParam)({ name: 'sessionId', description: 'Session ID' }),
    (0, swagger_1.ApiParam)({ name: 'id', description: 'Webhook ID' }),
    (0, swagger_1.ApiResponse)({ status: 200, description: 'Test result', type: dto_1.WebhookTestResponseDto }),
    (0, swagger_1.ApiResponse)({ status: 404, description: 'Webhook not found' }),
    __param(0, (0, common_1.Param)('sessionId')),
    __param(1, (0, common_1.Param)('id')),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String, String]),
    __metadata("design:returntype", Promise)
], WebhookController.prototype, "test", null);
__decorate([
    (0, auth_decorators_1.Capability)(api_key_permissions_1.ApiKeyCapability.WEBHOOKS_WRITE),
    (0, common_1.Delete)(':id'),
    (0, auth_decorators_1.RequireRole)(api_key_entity_1.ApiKeyRole.OPERATOR),
    (0, common_1.HttpCode)(common_1.HttpStatus.NO_CONTENT),
    (0, swagger_1.ApiOperation)({ summary: 'Delete a webhook' }),
    (0, swagger_1.ApiParam)({ name: 'sessionId', description: 'Session ID' }),
    (0, swagger_1.ApiParam)({ name: 'id', description: 'Webhook ID' }),
    (0, swagger_1.ApiResponse)({ status: 204, description: 'Webhook deleted' }),
    (0, swagger_1.ApiResponse)({ status: 404, description: 'Webhook not found' }),
    __param(0, (0, common_1.Param)('sessionId')),
    __param(1, (0, common_1.Param)('id')),
    __param(2, (0, auth_decorators_1.CurrentApiKey)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String, String, api_key_entity_1.ApiKey]),
    __metadata("design:returntype", Promise)
], WebhookController.prototype, "delete", null);
exports.WebhookController = WebhookController = __decorate([
    (0, swagger_1.ApiTags)('webhooks'),
    (0, common_1.Controller)('sessions/:sessionId/webhooks'),
    __metadata("design:paramtypes", [webhook_service_1.WebhookService,
        audit_service_1.AuditService])
], WebhookController);
//# sourceMappingURL=webhook.controller.js.map