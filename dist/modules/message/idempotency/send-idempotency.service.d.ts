import { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Repository } from 'typeorm';
import { SendIdempotencyKey } from '../entities/send-idempotency-key.entity';
export declare const SEND_IDEMPOTENCY_TTL_MS: number;
export declare const SEND_IDEMPOTENCY_STALE_PENDING_MS: number;
export declare const IDEMPOTENCY_KEY_PATTERN: RegExp;
export declare const IDEMPOTENCY_KEY_MAX_LENGTH = 255;
export declare function isValidIdempotencyKey(key: string): boolean;
export declare function hashSendRequest(route: string, body: unknown): string;
export type SendIdempotencyClaim = {
    kind: 'claimed';
    id: string;
} | {
    kind: 'replay';
    body: unknown;
} | {
    kind: 'mismatch';
} | {
    kind: 'in_progress';
} | {
    kind: 'outcome_unknown';
};
export declare class SendIdempotencyService implements OnModuleInit, OnModuleDestroy {
    private readonly keys;
    private readonly logger;
    private pruneTimer;
    private readonly owedReleases;
    private releaseTimer;
    private releaseDelayMs;
    private pruneInFlight;
    private stopped;
    constructor(keys: Repository<SendIdempotencyKey>);
    onModuleInit(): void;
    onModuleDestroy(): Promise<void>;
    claim(input: {
        sessionId: string;
        key: string;
        route: string;
        requestHash: string;
    }): Promise<SendIdempotencyClaim>;
    private classify;
    handOver(id: string): Promise<void>;
    complete(id: string, responseBody: unknown): Promise<void>;
    release(id: string): Promise<void>;
    private oweRelease;
    private retryReleases;
    markFailed(id: string): Promise<void>;
    pruneExpired(now?: Date): Promise<number>;
    private runPruneExpired;
}
