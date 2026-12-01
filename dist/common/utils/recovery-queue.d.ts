import type { RecoveryJournal } from './recovery-journal';
export type RecoveryLane = 'session' | 'send' | 'receive' | 'history' | 'change' | 'purge' | 'dispatch';
export declare const sendRerunKey: (sessionId: string, waMessageId: string) => string;
export declare const receivedRowKey: (sessionId: string, waMessageId: string) => string;
export type RecoveryLoss = 'count' | 'age' | 'bytes' | 'failures' | 'shutdown';
export interface RecoveryRecord {
    readonly lane: RecoveryLane;
    readonly sessionId: string;
    readonly since: number;
    bytes(): number;
    ageCapped(): boolean;
    expendable?(): boolean;
    pinned?(): boolean;
    prepare?(): Promise<void>;
    insertsMessages?(): boolean;
    retry(): Promise<boolean>;
    lost(reason: RecoveryLoss): void;
    dropped?(): void;
}
export interface RecoveryCodec {
    encode(record: RecoveryRecord): unknown;
    decode(key: string, value: unknown): RecoveryRecord | undefined;
}
export interface RecoveryQueueOptions {
    maxBytes: number;
    maxRecords: Record<RecoveryLane, number>;
    maxAgeMs: Record<RecoveryLane, number>;
    baseDelayMs: number;
    capDelayMs: number;
    now?: () => number;
    journal?: RecoveryJournal;
}
export declare const RECOVERY_MAX_RECORD_FAILURES = 3;
export declare const RECOVERY_MAX_BYTES: number;
export declare const RECOVERY_MAX_RECORDS: Readonly<Record<RecoveryLane, number>>;
export declare const RECOVERY_MAX_AGE_MS: number;
export declare function recoveryQueueOptions(postgres: boolean, graceMs: number): RecoveryQueueOptions;
export declare function isDatabaseUnavailable(error: unknown): boolean;
export declare class RecoveryQueue {
    private readonly options;
    private readonly lanes;
    private readonly evictable;
    private readonly sizes;
    private bytes;
    private readonly failures;
    private readonly now;
    private timer?;
    private running?;
    private failing;
    private delayMs;
    private readonly stopped;
    private readonly drained;
    private readonly codecs;
    private readonly waiting;
    private held;
    constructor(options: RecoveryQueueOptions);
    register(lane: RecoveryLane, codec: RecoveryCodec): void;
    ready(): void;
    get size(): number;
    records(lane: RecoveryLane): IterableIterator<RecoveryRecord>;
    get(lane: RecoveryLane, key: string): RecoveryRecord | undefined;
    park(key: string, record: RecoveryRecord): void;
    remeasure(lane: RecoveryLane, key: string): void;
    settle(lane: RecoveryLane, key: string): void;
    forget(sessionId: string): void;
    drain(budgetMs: number, lanes?: readonly RecoveryLane[]): Promise<void>;
    isDrained(lane: RecoveryLane): boolean;
    flush(): Promise<void>;
    private entries;
    private live;
    private kept;
    private schedule;
    private pass;
    private step;
    private recovered;
    private measure;
    private forgetSize;
    private journal;
    private journaled;
    private drop;
    private release;
    private bound;
    private evictAged;
}
