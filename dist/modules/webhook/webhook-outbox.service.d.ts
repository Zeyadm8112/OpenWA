import { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { EntityManager, Repository } from 'typeorm';
import { WebhookOutboxEvent, WebhookOutboxState } from './entities/webhook-outbox-event.entity';
import type { MessageEngineRef } from '../message/entities/message.entity';
import { RecoveryJournal } from '../../common/utils/recovery-journal';
export declare const OUTBOX_OPEN_BATCH_CHUNK_SIZE = 90;
export declare const OUTBOX_UNREADABLE_RETRY_MS: number;
export interface ReplayableDelivery {
    id: string;
    webhookId: string;
    sessionId: string;
    event: string;
    idempotencyKey: string;
    payload: Record<string, unknown>;
    attempts: number;
    deliveryId?: string;
    state?: WebhookOutboxState | null;
}
export type OutboxOpenRow = Omit<ReplayableDelivery, 'id' | 'attempts'> & {
    deliveryId: string;
    engineRef?: MessageEngineRef | null;
};
export type MessageCopyFilter = (delivery: {
    webhookId: string;
    event: string;
}, payload: Record<string, unknown>) => boolean | Promise<boolean>;
export type MessageCopyPredicate = (payload: Record<string, unknown>, engineRef?: MessageEngineRef | null) => boolean | Promise<boolean>;
export declare const MESSAGE_DELIVERY_EVENTS: string[];
export declare function messageDeliveryKeys(sessionId: string, waMessageId: string): {
    pattern: string;
    keyFor: (webhookId: string) => string;
};
export declare function messageEditKeys(sessionId: string, waMessageId: string): string;
export type MessageHold = 'revoke' | 'copies';
export declare const LOST_COPY_ERROR = "Not sent: its kept copy was dropped while the database could not answer, so a change of its message could not reach it";
export type QueuedCopyListener = (deliveryId: string, data: Record<string, unknown> | null, lost?: 'kept' | 'taken') => void;
export declare const MESSAGE_CHANGE_EVENTS: string[];
export declare function redactedMessagePayload(payload: Record<string, unknown>): Record<string, unknown>;
export declare function editedMessagePayload(payload: Record<string, unknown>, body: string): Record<string, unknown>;
export type MessageCopyChange = {
    kind: 'close';
} | {
    kind: 'redact';
} | {
    kind: 'rewrite';
    body: string;
};
export declare function changedMessagePayload(payload: Record<string, unknown>, change: MessageCopyChange): Record<string, unknown> | null;
export declare class WebhookOutboxService implements OnModuleInit, OnModuleDestroy {
    private readonly outbox;
    private readonly journal?;
    private readonly logger;
    private stopPruneInterval?;
    private pruneFollowUp?;
    private readonly pruneMaxRows;
    private readonly inFlightPrunes;
    private stopped;
    private readonly unreadableUntil;
    private readonly heldMessages;
    private readonly unwritten;
    private readonly unwrittenFresh;
    private readonly unwrittenChanged;
    private contentBytes;
    private readonly unwrittenShed;
    private shedBytes;
    private readonly queuedByMessage;
    constructor(outbox: Repository<WebhookOutboxEvent>, journal?: RecoveryJournal | undefined);
    private restoreCopy;
    private indexQueued;
    private journaledCopies;
    private journalEntry;
    private journalCopy;
    holdMessage(sessionId: string, waMessageId: string, held: MessageHold | false): void;
    isMessageHeld(idempotencyKey: string, webhookId: string, delivery?: {
        sessionId: string;
        event: string;
        data?: Record<string, unknown> | null;
    }): boolean;
    onModuleInit(): void;
    onModuleDestroy(): Promise<void>;
    pruneSettled(olderThanDays: number, maxRows?: number): Promise<number>;
    open(row: OutboxOpenRow): Promise<void>;
    openBatch(rows: readonly OutboxOpenRow[], manager?: EntityManager): Promise<OutboxOpenRow[] | null>;
    updatePendingPayload(webhookId: string, idempotencyKey: string, payload: Record<string, unknown>): Promise<boolean>;
    closePendingForMessage(sessionId: string, waMessageId: string, shouldApply?: MessageCopyPredicate): Promise<void>;
    changeOpenForMessage(sessionId: string, waMessageId: string, change: MessageCopyChange, shouldApply?: MessageCopyPredicate, passes?: MessageCopyFilter): Promise<void>;
    private closeOpenEditsForMessage;
    redactPendingForMessage(sessionId: string, waMessageId: string, shouldApply?: MessageCopyPredicate): Promise<void>;
    rewritePendingForMessage(sessionId: string, waMessageId: string, body: string, shouldApply?: MessageCopyPredicate): Promise<void>;
    engineRefsFor(webhookKeys: ReadonlyArray<{
        webhookId: string;
        idempotencyKey: string;
    }>): Promise<Map<string, MessageEngineRef>>;
    private findPendingForMessage;
    holdUnwritten(rows: readonly OutboxOpenRow[]): void;
    unwrittenCopy(webhookId: string, idempotencyKey: string, event: string): Record<string, unknown> | null | undefined;
    forgetUnqueued(webhookId: string, idempotencyKey: string, event: string): void;
    forgetUnwritten(webhookId: string, idempotencyKey: string, event: string): void;
    private queuedCopyChanged?;
    onQueuedCopyChanged(listener: QueuedCopyListener): void;
    queuedCopiesOf(sessionId: string, waMessageId: string): Array<[string, boolean]>;
    messageHold(sessionId: string, waMessageId: string): MessageHold | undefined;
    hasUnwritten(webhookId: string, idempotencyKey: string, event: string): boolean;
    queuedUnwritten(webhookId: string, idempotencyKey: string, deliveryId: string, event: string): {
        sessionId: string;
        messageId?: string;
    } | undefined;
    queuedCopies(): Array<{
        webhookId: string;
        idempotencyKey: string;
        event: string;
        deliveryId: string;
        change?: Record<string, unknown> | null;
        lost?: 'kept' | 'taken';
    }>;
    private unwrittenSet;
    private countUnwritten;
    private setUnwrittenData;
    private boundUnwritten;
    private boundShed;
    private logLostCopy;
    changeUnwrittenForMessage(sessionId: string, waMessageId: string, change: MessageCopyChange, shouldApply?: MessageCopyPredicate, passes?: MessageCopyFilter): Promise<void>;
    currentMessagePayload(webhookId: string, idempotencyKey: string, event: string): Promise<Record<string, unknown> | null | undefined | 'lost'>;
    close(webhookId: string, idempotencyKey: string, state: Exclude<WebhookOutboxState, 'pending' | 'queued'>, event: string): Promise<void>;
    markQueued(webhookId: string, idempotencyKey: string, deliveryId: string): Promise<void>;
    markPending(webhookId: string, idempotencyKey: string, deliveryId: string): Promise<void>;
    findStale(olderThan: Date, limit: number, afterId?: string, onScanned?: (lastId: string, covered: number) => void): Promise<ReplayableDelivery[]>;
    private unreadableIds;
    private leaveOut;
    countAttempt(id: string, attempts: number): Promise<boolean>;
}
