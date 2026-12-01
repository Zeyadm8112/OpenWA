import type { RecoveryLoss, RecoveryRecord } from '../../common/utils/recovery-queue';
import type { IncomingMessage } from '../../engine/interfaces/whatsapp-engine.interface';
export interface ReceivedRowSteps {
    store(row: ReceivedRow): Promise<boolean>;
    released(row: ReceivedRow, reason?: RecoveryLoss): void;
}
export declare class ReceivedRow implements RecoveryRecord {
    readonly key: string;
    readonly sessionId: string;
    readonly row: Record<string, unknown>;
    readonly direction: 'incoming' | 'outgoing';
    readonly since: number;
    private readonly steps;
    readonly lane: "receive";
    private readonly size;
    constructor(key: string, sessionId: string, row: Record<string, unknown>, direction: 'incoming' | 'outgoing', since: number, steps: ReceivedRowSteps);
    bytes(): number;
    ageCapped(): boolean;
    insertsMessages(): boolean;
    retry(): Promise<boolean>;
    lost(reason: RecoveryLoss): void;
    dropped(): void;
}
interface JournaledRow {
    s: string;
    r: Record<string, unknown>;
    d: 'incoming' | 'outgoing';
    t: number;
}
export declare const journalReceivedRow: (record: ReceivedRow) => JournaledRow;
export declare function restoredReceivedRow(value: unknown): {
    sessionId: string;
    row: Record<string, unknown>;
    direction: 'incoming' | 'outgoing';
    since: number;
} | undefined;
export interface KeptInboundSteps {
    redeliver(kept: KeptInbound): Promise<boolean>;
    released(kept: KeptInbound, reason?: RecoveryLoss): void;
}
export declare class KeptInbound implements RecoveryRecord {
    readonly key: string;
    readonly sessionId: string;
    readonly messageId: string;
    readonly raw: string;
    readonly kind: KeptInboundKind;
    readonly targetId: string | undefined;
    readonly since: number;
    private readonly steps;
    readonly lane: "receive";
    constructor(key: string, sessionId: string, messageId: string, raw: string, kind: KeptInboundKind, targetId: string | undefined, since: number, steps: KeptInboundSteps);
    bytes(): number;
    ageCapped(): boolean;
    pinned(): boolean;
    expendable(): boolean;
    retry(): Promise<boolean>;
    lost(reason: RecoveryLoss): void;
    dropped(): void;
}
export type KeptInboundKind = 'message' | 'copy' | 'blank' | 'text' | 'remove' | 'wipe' | 'story' | 'story-removal' | 'forward' | 'chat-state';
export declare const keptInboundKey: (sessionId: string, id: string, kind: KeptInboundKind, changeId?: string) => string;
interface JournaledInbound {
    s: string;
    i: string;
    m: string;
    c?: Exclude<KeptInboundKind, 'message'>;
    g?: string;
    t: number;
}
export declare const journalKeptInbound: (record: KeptInbound) => JournaledInbound;
export declare function restoredKeptInbound(value: unknown): {
    sessionId: string;
    messageId: string;
    raw: string;
    kind: KeptInboundKind;
    targetId?: string;
    since: number;
} | undefined;
export interface KeptHistorySteps {
    store(kept: KeptHistory): Promise<boolean>;
    released(kept: KeptHistory, reason?: RecoveryLoss): void;
}
export declare class KeptHistory implements RecoveryRecord {
    readonly key: string;
    readonly sessionId: string;
    readonly messages: IncomingMessage[];
    readonly since: number;
    private readonly steps;
    readonly lane: "history";
    private readonly size;
    constructor(key: string, sessionId: string, messages: IncomingMessage[], since: number, steps: KeptHistorySteps);
    bytes(): number;
    ageCapped(): boolean;
    expendable(): boolean;
    insertsMessages(): boolean;
    retry(): Promise<boolean>;
    lost(reason: RecoveryLoss): void;
    dropped(): void;
}
export declare const journalKeptHistory: (record: KeptHistory) => {
    s: string;
    m: IncomingMessage[];
    t: number;
};
export declare function restoredKeptHistory(value: unknown): {
    sessionId: string;
    messages: IncomingMessage[];
    since: number;
} | undefined;
export {};
