import { SendIdempotencyService } from './send-idempotency.service';
export declare const CLAIMABLE_SESSION_ID_MAX_LENGTH = 255;
export declare function sendFailureProvesNothingSent(error: unknown): boolean;
export interface IdempotentSend {
    sessionId: string;
    key: string;
    route: string;
    body: unknown;
}
export type IdempotentSendClaim = {
    kind: 'unclaimed';
} | {
    kind: 'replay';
    body: unknown;
} | {
    kind: 'claimed';
    id: string;
};
export declare function claimIdempotentSend(store: SendIdempotencyService, { sessionId, key, route, body }: IdempotentSend): Promise<IdempotentSendClaim>;
export declare function runClaimedSend(store: SendIdempotencyService, id: string, send: () => Promise<unknown>): Promise<unknown>;
export declare function handOverSend(): Promise<void>;
export declare function isHandOverRefusal(error: unknown): boolean;
export declare function runIdempotentSend(store: SendIdempotencyService, request: IdempotentSend, send: () => Promise<unknown>): Promise<{
    replayed: boolean;
    body: unknown;
}>;
