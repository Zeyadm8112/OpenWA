import { type MessageMedia } from 'whatsapp-web.js';
export interface EvaluatePage {
    evaluate<A extends unknown[], R>(fn: (...args: A) => R, ...args: A): Promise<Awaited<R>>;
}
export type PageWrite = {
    kind: 'subject';
    chatId: string;
    subject: string;
} | {
    kind: 'description';
    chatId: string;
    description: string;
} | {
    kind: 'picture';
    chatId: string;
    picture: MessageMedia;
} | {
    kind: 'property';
    chatId: string;
    property: 'announcement' | 'restrict' | 'member_add_mode';
    value: 0 | 1;
};
export type PageWriteAnswer = {
    status: number;
    local?: true;
} | 'missing' | 'no-helpers';
export declare function runWriteInPage(write: PageWrite): Promise<PageWriteAnswer>;
export type PinAnswer = boolean | {
    status: number;
    local?: true;
} | 'legacy' | 'missing';
export declare function pinInPage(messageId: string, pin: boolean, durationSeconds: number): Promise<PinAnswer>;
export interface WriteOutcome {
    request: string;
    nothing: string;
    refused: (status: number, local: boolean) => string;
}
export declare function isRetryableStatus(status: number): boolean;
export declare function settleWriteStatus(status: number, outcome: WriteOutcome, local?: boolean): void;
