import { ConfigService } from '@nestjs/config';
import { HookEvent, HookHandler } from './hook.interfaces';
export declare const PRE_EGRESS_HOOK_EVENTS: ReadonlySet<HookEvent>;
export declare const HOOK_FAIL_CLOSED_SYMBOL: unique symbol;
export declare const HOOK_WAIT_FOR_ROOM_SYMBOL: unique symbol;
export declare const HOOK_BURST_SYMBOL: unique symbol;
export declare const HOOK_DISPATCH_SYMBOL: unique symbol;
export declare class HookExecutionError extends Error {
    readonly pluginId: string;
    readonly event: HookEvent;
    constructor(pluginId: string, event: HookEvent, cause?: unknown);
}
export declare function normalizeHookPriority(priority: unknown): number;
export declare function safeFormatHookError(error: unknown, fallback?: string, seen?: WeakSet<object>): string;
export declare function cloneHookData<T>(value: T): T;
export interface HookExecuteOptions<T> {
    sessionId?: string;
    source: string;
    accept?: (data: T) => boolean;
    isolateData?: boolean;
    normalizeData?: (data: T) => T;
    failClosed?: boolean;
    waitForRoom?: boolean;
    burstId?: number;
    onDispatch?: (ended: Promise<unknown>) => void;
}
export declare class HookManager {
    private readonly configService?;
    private readonly logger;
    private readonly hooks;
    private readonly pluginHooks;
    private readonly inFlightEvents;
    private readonly echoOrigins;
    private readonly pendingEchoOriginSends;
    private nextHookId;
    constructor(configService?: ConfigService | undefined);
    isPreEgressFailClosed(): boolean;
    register(pluginId: string, event: HookEvent, handler: HookHandler, priority?: number): string;
    unregister(hookId: string): void;
    setPriority(hookId: string, priority: number): void;
    unregisterPlugin(pluginId: string): void;
    unregisterPluginExcept(pluginId: string, keepEvents: ReadonlySet<HookEvent>): void;
    getPluginHookIds(pluginId: string): Set<string>;
    unregisterPluginHookIds(pluginId: string, hookIds: ReadonlySet<string>): void;
    unregisterPluginHooksNotIn(pluginId: string, keepHookIds: ReadonlySet<string>): void;
    execute<T>(event: HookEvent, data: T, options: HookExecuteOptions<T>): Promise<{
        continue: boolean;
        data: T;
    }>;
    runInFlight<T>(events: Iterable<HookEvent>, fn: () => T): T;
    isInFlight(event: HookEvent): boolean;
    isEventInFlight(event: HookEvent): boolean;
    beginEchoOriginSend(sessionId: string): () => void;
    waitForPendingEchoOriginSends(sessionId: string): Promise<void>;
    markEchoOrigin(sessionId: string, waMessageId: string): void;
    consumeEchoOrigin(sessionId: string, waMessageId: string): boolean;
    private pruneExpiredEchoOrigins;
    currentInFlight(): HookEvent[];
    private runHandlers;
    hasHooks(event: HookEvent): boolean;
    getHookCount(event: HookEvent): number;
    getRegisteredHooks(): Record<HookEvent, {
        pluginId: string;
        priority: number;
    }[]>;
    getPluginEvents(pluginId: string): HookEvent[];
}
