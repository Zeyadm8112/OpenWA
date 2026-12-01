import { AsyncLocalStorage } from 'async_hooks';
import { WorkerToHostMessage, HostToWorkerMessage } from './protocol';
import type { HookEvent } from '../../hooks/hook.interfaces';
export interface WorkerDispatchStore {
    config?: Record<string, unknown>;
    inFlight?: string[];
    dispatchId?: string;
    netScopeId?: string;
}
export declare const hookConfigStore: AsyncLocalStorage<WorkerDispatchStore>;
export declare const hookOriginStore: AsyncLocalStorage<{
    event?: HookEvent;
}>;
export interface WorkerHookContext {
    event: string;
    data: unknown;
    sessionId?: string;
    source: string;
    timestamp: Date;
}
export interface WorkerHookResult {
    continue: boolean;
    data?: unknown;
    error?: Error;
}
export type WorkerHookHandler = (ctx: WorkerHookContext) => Promise<WorkerHookResult> | WorkerHookResult;
export declare function isThenable<T = unknown>(value: unknown): value is PromiseLike<T>;
export declare class WorkerHookRegistry {
    private readonly post;
    private readonly handlers;
    constructor(post: (message: WorkerToHostMessage) => void);
    register(event: string, handler: WorkerHookHandler, rawPriority?: unknown): void;
    handleHook(message: Extract<HostToWorkerMessage, {
        kind: 'hook';
    }>): Promise<void>;
    private dispatch;
}
