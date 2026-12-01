import type { RecoveryLoss, RecoveryRecord } from '../../common/utils/recovery-queue';
export interface ChatPurgeSteps {
    purge(record: KeptChatPurge): Promise<boolean>;
    released(record: KeptChatPurge, reason?: RecoveryLoss): void;
}
export declare class KeptChatPurge implements RecoveryRecord {
    readonly key: string;
    readonly sessionId: string;
    readonly chatId: string;
    readonly cutoff: number;
    readonly since: number;
    private readonly steps;
    readonly lane: "purge";
    constructor(key: string, sessionId: string, chatId: string, cutoff: number, since: number, steps: ChatPurgeSteps);
    bytes(): number;
    ageCapped(): boolean;
    retry(): Promise<boolean>;
    lost(reason: RecoveryLoss): void;
    dropped(): void;
}
export declare const chatPurgeKey: (sessionId: string, chatId: string) => string;
export declare const journalChatPurge: (record: KeptChatPurge) => {
    s: string;
    c: string;
    u: number;
    t: number;
};
export declare function restoredChatPurge(value: unknown): {
    sessionId: string;
    chatId: string;
    cutoff: number;
    since: number;
} | undefined;
