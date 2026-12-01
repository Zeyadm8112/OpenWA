import { OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { EntityManager, Repository } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { Webhook } from './entities/webhook.entity';
import { WebhookDeliveryFailure } from './entities/webhook-delivery-failure.entity';
import { Session } from '../session/entities/session.entity';
import { CreateWebhookDto, UpdateWebhookDto } from './dto';
import { WEBHOOK_PRUNE_SHUTDOWN_WAIT_MS } from '../../common/services/shutdown-budget';
import { ListOptions } from '../../common/utils/paginate';
import { PreparedWebhookDelivery, WebhookDeliveryService } from './webhook-delivery.service';
import type { MessageCopyChange, MessageCopyPredicate, MessageHold } from './webhook-outbox.service';
import type { MessageEngineRef } from '../message/entities/message.entity';
import type { RecoveryQueue } from '../../common/utils/recovery-queue';
export type { WebhookPayload, WebhookJobData, PreparedWebhookDelivery } from './webhook-delivery.service';
export type { OutboxOpenRow } from './webhook-outbox.service';
export { WEBHOOK_PRUNE_SHUTDOWN_WAIT_MS };
export declare class WebhookService implements OnModuleInit, OnModuleDestroy {
    private readonly webhookRepository;
    private readonly failureRepository;
    private readonly sessionRepository;
    private readonly configService;
    private readonly delivery;
    private readonly logger;
    private stopPruneIntervals;
    private readonly inFlightPrunes;
    private stopped;
    constructor(webhookRepository: Repository<Webhook>, failureRepository: Repository<WebhookDeliveryFailure>, sessionRepository: Repository<Session>, configService: ConfigService, delivery: WebhookDeliveryService);
    onModuleInit(): void;
    onModuleDestroy(): Promise<void>;
    private trackPrune;
    pruneDeliveryFailures(olderThanDays: number): Promise<number>;
    pruneDeliveryFailurePayloads(olderThanHours: number): Promise<number>;
    private schedulePayloadPrune;
    private validateWebhookUrl;
    create(sessionId: string, dto: CreateWebhookDto): Promise<Webhook>;
    findBySession(sessionId: string): Promise<Webhook[]>;
    findAll(allowedSessions?: string[] | null, opts?: ListOptions): Promise<Webhook[]>;
    listDeliveryFailures(opts?: ListOptions & {
        sessionId?: string;
    }, allowedSessions?: string[] | null): Promise<Array<WebhookDeliveryFailure & {
        replayable: boolean;
    }>>;
    findOne(sessionId: string, id: string): Promise<Webhook>;
    update(sessionId: string, id: string, dto: UpdateWebhookDto): Promise<Webhook>;
    delete(sessionId: string, id: string): Promise<void>;
    test(sessionId: string, webhookId: string): Promise<{
        success: boolean;
        statusCode?: number;
        error?: string;
    }>;
    dispatch(sessionId: string, event: string, data: Record<string, unknown>, options?: {
        engineRef?: MessageEngineRef | null;
    }): Promise<void>;
    prepareDeliveries(sessionId: string, event: string, data: Record<string, unknown>, options?: {
        throwOnLookupError?: boolean;
        engineRef?: MessageEngineRef | null;
    }): Promise<PreparedWebhookDelivery[]>;
    openPreparedDeliveries(prepared: readonly PreparedWebhookDelivery[], manager?: EntityManager): Promise<PreparedWebhookDelivery[] | null>;
    reconcilePreparedDeliveries(committed: readonly PreparedWebhookDelivery[], sessionId: string, event: string, finalData: Record<string, unknown>, owned?: readonly PreparedWebhookDelivery[], openNew?: boolean, engineRef?: MessageEngineRef | null): Promise<PreparedWebhookDelivery[]>;
    dispatchPreparedDeliveries(prepared: readonly PreparedWebhookDelivery[]): Promise<void>;
    cancelPreparedDeliveries(prepared: readonly PreparedWebhookDelivery[]): Promise<void>;
    closePendingDeliveriesForMessage(sessionId: string, waMessageId: string, shouldApply?: MessageCopyPredicate): Promise<void>;
    redactPendingDeliveriesForMessage(sessionId: string, waMessageId: string, shouldApply?: MessageCopyPredicate): Promise<void>;
    changeMessageCopies(sessionId: string, waMessageId: string, change: MessageCopyChange, shouldApply?: MessageCopyPredicate): Promise<void>;
    recoveryQueue(): RecoveryQueue;
    setSessionOwnership(owns: (sessionId: string) => boolean): void;
    holdMessage(sessionId: string, waMessageId: string, held: MessageHold | false): void;
    rewritePendingDeliveriesForMessage(sessionId: string, waMessageId: string, body: string, shouldApply?: MessageCopyPredicate): Promise<void>;
}
