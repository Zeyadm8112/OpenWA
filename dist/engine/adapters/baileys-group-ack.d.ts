import type { MessageReceiptEvent } from '../interfaces/whatsapp-engine.interface';
export type GroupAckStatus = 'delivered' | 'read';
export declare const GROUP_ACK_MAX_MESSAGES = 500;
export declare const GROUP_ACK_MAX_KEYS = 300000;
export declare const GROUP_ACK_FOLLOW_MS: number;
export declare const GROUP_ACK_RETRY_MS = 30000;
export declare const GROUP_ACK_MAX_HELD = 5000;
export interface GroupAckHost {
    readRoster(groupId: string): Promise<string[][] | null>;
    resolvePhone?(jid: string): string | null;
    report(messageId: string, status: GroupAckStatus, chatId: string): void;
    warn(message: string, context: Record<string, unknown>): void;
}
export declare class GroupAckAggregator {
    private readonly host;
    private readonly now;
    private readonly maxMessages;
    private readonly maxKeys;
    private readonly maxHeld;
    private readonly entries;
    private readonly loading;
    private readonly reading;
    private readonly unreadable;
    private readonly outdated;
    private readonly held;
    private heldCount;
    private weight;
    constructor(host: GroupAckHost, now?: () => number, maxMessages?: number, maxKeys?: number, maxHeld?: number);
    record(event: MessageReceiptEvent): Promise<void>;
    membershipChanged(groupId: string): void;
    forget(chatId: string, participants: string[]): void;
    private count;
    private settle;
    private report;
    private follow;
    private load;
    private readCurrentRoster;
    private readRoster;
    private markUnreadable;
    private hold;
    private release;
    private memberOf;
    private remember;
    private drop;
}
