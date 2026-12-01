import { ConfigService } from '@nestjs/config';
import { Repository } from 'typeorm';
import { Webhook } from '../entities/webhook.entity';
import { WebhookDeliveryFailure } from '../entities/webhook-delivery-failure.entity';
import type { WebhookPayload } from '../webhook-delivery.service';
import { type LoggerService } from '../../../common/services/logger.service';
import { HookManager } from '../../../core/hooks';
export interface PreflightContext {
    sessionId: string;
    event: string;
    baseData: Record<string, unknown>;
}
export declare class DeliveryPreflight {
    private readonly failureRepository;
    private readonly configService;
    private readonly hookManager;
    private readonly logger;
    constructor(failureRepository: Repository<WebhookDeliveryFailure>, configService: ConfigService, hookManager: HookManager, logger: LoggerService);
    recordUndelivered(webhook: Webhook, deliveryId: string, idempotencyKey: string, error: unknown, action: string, ctx: PreflightContext): Promise<boolean>;
    private isPreEgressFailClosed;
    preflightDelivery(webhook: Webhook, deliveryId: string, idempotencyKey: string, ctx: PreflightContext): Promise<{
        finalPayload: WebhookPayload;
        body: string;
    } | 'cancelled' | 'unrecorded' | null>;
}
