import { MessageDirection, type MessageEngineRef } from '../message/entities/message.entity';
import { type ContactDirectory } from '../../engine/identity/jid-candidates';
export interface StoredMessageRef {
    chatId: string;
    direction: MessageDirection;
    author?: string | null;
    engineRef?: MessageEngineRef | null;
}
export interface MutationSource {
    kind: 'edit' | 'revoke' | 'reaction';
    chatId: string;
    fromMe?: boolean;
    author?: string;
    admin?: boolean;
    callerChatId?: string;
    filedAs?: Pick<MutationSource, 'chatId' | 'fromMe' | 'author'>;
}
export declare function phoneKey(local: string): string;
export declare function phoneSpellings(local: string): string[];
export declare function storedSpellings(jid: string, directory?: ContactDirectory): Promise<string[]>;
export declare function provablyDifferent(a?: string | null, b?: string | null, resolveLid?: (jid: string) => string | null): boolean;
export declare function mutationTargetsForeignRow(row: StoredMessageRef, source: MutationSource, resolveLid?: (jid: string) => string | null): 'chat' | 'direction' | 'author' | null;
export declare function mutationTargetsForeignRowPersisted(row: StoredMessageRef, source: MutationSource, resolveLid?: (jid: string) => Promise<string | null>): Promise<'chat' | 'direction' | 'author' | null>;
export declare function receiptTargetsForeignRow(row: StoredMessageRef, chatId: string, resolveLid?: (jid: string) => string | null): boolean;
export declare function receiptTargetsForeignRowPersisted(row: StoredMessageRef, chatId: string, resolveLid?: (jid: string) => Promise<string | null>): Promise<boolean>;
