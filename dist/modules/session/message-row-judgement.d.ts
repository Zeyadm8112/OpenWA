import { type MutationSource, type StoredMessageRef } from './message-mutation-guard';
export type JudgedRow = StoredMessageRef & {
    from?: string;
    to?: string;
};
export declare function judgeStoredRow(row: JudgedRow, waMessageId: string, source: MutationSource, resolveLid?: (jid: string) => Promise<string | null>): Promise<{
    reason: 'chat' | 'direction' | 'author' | null;
    moved: boolean;
}>;
export declare const revokeSourceFor: (ref: StoredMessageRef) => MutationSource;
export declare function outboxPayloadPredicate(source: MutationSource, resolveLid?: (jid: string) => Promise<string | null>, allowUnverifiedFallback?: boolean, filed?: MutationSource): (payload: Record<string, unknown>, engineRef?: StoredMessageRef | null) => Promise<boolean>;
