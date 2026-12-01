import { IngressSignatureSpec } from '../../core/plugins/plugin.interfaces';
export interface VerifyInput {
    rawBody: string;
    headers: Record<string, string>;
    secret: string;
    now: number;
    instanceId: string;
}
export declare function resolveIngressTimestampToleranceSec(env?: NodeJS.ProcessEnv): number;
export declare function ingressDeliveryVerified(scheme: IngressSignatureSpec['scheme'], rawBody: string, query: Record<string, string>): boolean;
export declare function isQueryBorne(rawBody: string, query: Record<string, string> | undefined): boolean;
export declare function verifyIngressSignature(spec: IngressSignatureSpec, input: VerifyInput): {
    ok: boolean;
    reason?: string;
};
