import type { SearchQuery, SearchResults } from '../../../modules/search/search.types';
import type { HookEvent } from '../../hooks/hook.interfaces';
export type PluginLifecycleMethod = 'onLoad' | 'onEnable' | 'onDisable' | 'onUnload';
export interface SandboxStaticContext {
    pluginId: string;
    config: Record<string, unknown>;
}
export interface SandboxDispatchContext {
    sessionId?: string;
    instanceId?: string;
}
export type PluginLogLevel = 'log' | 'debug' | 'warn' | 'error';
export declare const SANDBOX_LOG_MAX_PER_WINDOW = 200;
export declare const SANDBOX_LOG_WINDOW_MS = 10000;
export declare const SANDBOX_MAX_INFLIGHT_CAPS = 32;
export declare const SANDBOX_MAX_PENDING_CAPS: number;
export declare const SANDBOX_MAX_HELD_CAPS = 10000;
export declare const SEND_CAP_VERBS: ReadonlySet<string>;
export type HostToWorkerMessage = {
    kind: 'load';
    mainPath: string;
    context?: SandboxStaticContext;
} | {
    kind: 'lifecycle';
    id: number;
    method: PluginLifecycleMethod;
} | {
    kind: 'cap-result';
    id: number;
    ok: true;
    result: unknown;
} | {
    kind: 'cap-result';
    id: number;
    ok: false;
    error: string;
} | {
    kind: 'hook';
    id: number;
    dispatchId?: string;
    netScopeId?: string;
    event: string;
    data: unknown;
    sessionId?: string;
    source: string;
    config?: Record<string, unknown>;
    inFlight?: string[];
    failClosed?: boolean;
} | {
    kind: 'config-change';
    config: Record<string, unknown>;
} | {
    kind: 'health-check';
    id: number;
} | {
    kind: 'webhook';
    id: number;
    dispatchId?: string;
    instanceId: string;
    route: string;
    method: string;
    headers: Record<string, string>;
    query: Record<string, string>;
    body: string;
    rawBody: string;
    verified: boolean;
    deliveryId: string;
    sessionId?: string;
    config?: Record<string, unknown>;
} | {
    kind: 'search';
    id: number;
    query: SearchQuery;
} | {
    kind: 'ping';
    id: number;
};
export type WorkerToHostMessage = {
    kind: 'ready';
} | {
    kind: 'lifecycle-result';
    id: number;
    ok: true;
} | {
    kind: 'lifecycle-result';
    id: number;
    ok: false;
    error: string;
} | {
    kind: 'cap';
    id: number;
    verb: string;
    args: unknown[];
    inFlight?: string[];
    dispatchId?: string;
    netScopeId?: string;
    originHook?: HookEvent;
} | {
    kind: 'hook-subscribe';
    event: string;
    priority?: number;
} | {
    kind: 'hook-result';
    id: number;
    continue: boolean;
    data?: unknown;
    error?: string;
} | {
    kind: 'log';
    level: PluginLogLevel;
    message: string;
    meta?: Record<string, unknown>;
} | {
    kind: 'health-result';
    id: number;
    healthy: boolean;
    message?: string;
} | {
    kind: 'webhook-subscribe';
    route: string;
} | {
    kind: 'webhook-result';
    id: number;
    status: number;
    headers?: Record<string, string>;
    body?: string;
    error?: string;
} | {
    kind: 'search-provider-register';
} | {
    kind: 'search-result';
    id: number;
    ok: true;
    results: SearchResults;
} | {
    kind: 'search-result';
    id: number;
    ok: false;
    error: string;
} | {
    kind: 'pong';
    id: number;
} | {
    kind: 'error';
    error: string;
};
export interface PluginWorkerChannel {
    postMessage(message: HostToWorkerMessage): void;
    onMessage(handler: (message: WorkerToHostMessage) => void): void;
    onExit(handler: (code: number) => void): void;
    terminate(): Promise<void>;
}
