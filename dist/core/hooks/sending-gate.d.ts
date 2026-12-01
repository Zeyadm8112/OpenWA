import { HookExecuteOptions, HookManager } from './hook-manager.service';
export declare function cloneGateInput<T extends object>(input: T): T;
export declare function sanitizeGateInputObject(raw: Record<string, unknown>): Record<string, unknown>;
export interface PinnedRoutingSnapshot {
    fields: Array<{
        field: string;
        present: boolean;
        value: unknown;
    }>;
    optionsRecipients: {
        present: boolean;
        value: unknown;
    };
}
export declare function capturePinnedRouting(input: object): PinnedRoutingSnapshot;
export declare function applyPinnedRouting(raw: Record<string, unknown>, snapshot: PinnedRoutingSnapshot): Record<string, unknown>;
export declare function normalizeSendingEnvelope<T>(envelope: T, snapshot: PinnedRoutingSnapshot): T;
export declare function buildSendingExecuteOptions<T>(sessionId: string, source: string, snapshot: PinnedRoutingSnapshot): HookExecuteOptions<T>;
export declare function applySendingGate<T extends object>(hookManager: HookManager, sessionId: string, type: string, input: T, source: string): Promise<T>;
