import { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Queue } from 'bullmq';
export declare const QUEUE_RETENTION_INTERVAL_MS: number;
export declare const QUEUE_RETENTION_BATCH = 1000;
export declare class QueueRetentionService implements OnModuleInit, OnModuleDestroy {
    private readonly logger;
    private readonly queues;
    private readonly failing;
    private stopInterval?;
    private stopped;
    constructor(webhookQueue: Queue, ingressQueue: Queue);
    onModuleInit(): void;
    onModuleDestroy(): void;
    private enforce;
}
