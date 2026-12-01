import type { IWhatsAppEngine } from '../../engine/interfaces/whatsapp-engine.interface';
import type { MessageStatus } from '../message/entities/message.entity';
import type { RecoveryLoss, RecoveryRecord } from '../../common/utils/recovery-queue';
import type { MutationSource, StoredMessageRef } from './message-mutation-guard';
export interface OwnRow {
    rowId?: string;
}
export interface RevokeSlot {
    source?: MutationSource;
    judge?: MutationSource;
    own?: OwnRow;
    announced: boolean;
    notify: boolean;
    unrevokedOnly?: boolean;
    outboxSettled?: boolean;
}
export interface EditSlot {
    body?: string;
    judge?: MutationSource;
    own?: OwnRow;
    mark: 'changed' | 'always' | 'never';
    announceText: boolean;
    outboxSettled?: boolean;
    textChanged?: boolean;
}
export interface ReactionSlot {
    value: string;
    judge: MutationSource;
    own?: OwnRow;
}
export interface AckSlot {
    judge: MutationSource;
    own?: OwnRow;
    ref?: StoredMessageRef;
    acks: Map<string, MessageStatus>;
}
export interface ChangeSlots {
    revoke?: RevokeSlot;
    edit?: EditSlot;
    reactions?: Map<string, ReactionSlot>;
    acks?: AckSlot;
}
export interface ParkedChangeSteps {
    outbox(change: ParkedChange): Promise<void>;
    apply(change: ParkedChange): Promise<void>;
    released(change: ParkedChange, reason?: RecoveryLoss): void;
}
export declare const slotNames: (slots: ChangeSlots) => string[];
export declare class ParkedChange implements RecoveryRecord {
    readonly sessionId: string;
    readonly waMessageId: string;
    engine: IWhatsAppEngine | undefined;
    readonly since: number;
    private readonly steps;
    readonly key: string;
    readonly lane: "change";
    readonly slots: ChangeSlots;
    private size;
    restored: boolean;
    constructor(sessionId: string, waMessageId: string, engine: IWhatsAppEngine | undefined, since: number, steps: ParkedChangeSteps, key?: string);
    bytes(): number;
    measure(): void;
    ageCapped(): boolean;
    expendable(): boolean;
    empty(): boolean;
    prepare(): Promise<void>;
    retry(): Promise<boolean>;
    lost(reason: RecoveryLoss): void;
    dropped(): void;
}
interface JournaledChange {
    s: string;
    m: string;
    t: number;
    revoke?: RevokeSlot;
    edit?: EditSlot;
    reactions?: Array<[string, ReactionSlot]>;
    acks?: Omit<AckSlot, 'acks'> & {
        acks: Array<[string, MessageStatus]>;
    };
}
export declare function journalChange(record: ParkedChange): JournaledChange;
export declare function restoredChange(value: unknown): {
    sessionId: string;
    waMessageId: string;
    since: number;
    slots: ChangeSlots;
} | undefined;
export {};
