export declare const FORWARDED_HOP_HEADER = "x-openwa-forwarded";
export declare const FORWARDED_HOP_TS_HEADER = "x-openwa-forwarded-ts";
export declare const FORWARDED_HOP_SIG_HEADER = "x-openwa-forwarded-sig";
export declare const DEFAULT_FORWARDED_HOP_MAX_SKEW_MS = 30000;
export type ForwardedHopHeaders = {
    [FORWARDED_HOP_HEADER]: string;
    [FORWARDED_HOP_TS_HEADER]: string;
    [FORWARDED_HOP_SIG_HEADER]: string;
};
export interface SignForwardedHopInput {
    secret: string;
    nodeId: string;
    method: string;
    path: string;
    nowMs?: number;
}
export interface VerifyForwardedHopInput {
    secret?: string;
    headers?: Record<string, string | string[] | undefined>;
    method?: string;
    path?: string;
    nowMs?: number;
    maxSkewMs?: number;
}
export declare function signForwardedHop(input: SignForwardedHopInput): ForwardedHopHeaders;
export declare function verifyForwardedHop(input: VerifyForwardedHopInput): boolean;
