export declare const WS_RESTRICTED_NODES_KEY = "openwa:ws:restricted-nodes";
export declare const WS_RESTRICTED_NODE_KEY_PREFIX = "openwa:ws:restricted-node:";
export declare const WS_RESTRICTED_PROBE_KEY = "openwa:ws:restricted-probe";
export declare const WS_RESTRICTED_TTL_MS = 30000;
export declare const WS_RESTRICTED_HEARTBEAT_MS = 10000;
export declare const WS_RESTRICTED_CACHE_TTL_MS = 2000;
export declare const PRUNE_STALE_MEMBERS_LUA: string;
export declare const WS_RESTRICTED_PRESENCE_TRACKER: unique symbol;
export interface RestrictedPresenceRedisClient {
    readonly status?: string;
    set(key: string, value: string, pxToken: 'PX', ttlMs: number): Promise<unknown>;
    del(...keys: string[]): Promise<unknown>;
    sadd(key: string, ...members: string[]): Promise<unknown>;
    srem(key: string, ...members: string[]): Promise<unknown>;
    smembers(key: string): Promise<string[]>;
    mget(...keys: string[]): Promise<Array<string | null>>;
    eval(script: string, numkeys: number, ...args: string[]): Promise<unknown>;
    quit?(): Promise<unknown>;
    disconnect?(): void;
}
export interface WsRestrictedPresenceOptions {
    nodeId?: string;
    ownsClient?: boolean;
    ttlMs?: number;
    heartbeatMs?: number;
    cacheTtlMs?: number;
    hasLocalRestricted?: () => boolean;
}
export declare class WsRestrictedPresenceTracker {
    private readonly client;
    private readonly logger;
    readonly nodeKey: string;
    private readonly ttlMs;
    private readonly heartbeatMs;
    private readonly cacheTtlMs;
    private readonly ownsClient;
    private localCheck?;
    private desiredLocal;
    private destroyed;
    private registered;
    private dirty;
    private renewRequested;
    private syncGeneration;
    private syncing;
    private syncLoop;
    private heartbeatTimer?;
    private pendingCheck;
    private distrustUntil;
    private cachedCheck;
    private checkEpoch;
    constructor(client: RestrictedPresenceRedisClient | null, options?: WsRestrictedPresenceOptions);
    static createDefault(nodeId: string, hasLocalRestricted: () => boolean): WsRestrictedPresenceTracker;
    bindLocalCheck(hasLocalRestricted: () => boolean): void;
    start(): void;
    handleRedisReady(): void;
    syncLocal(hasLocalRestricted: boolean): Promise<void>;
    private invalidateCheckCache;
    hasRestrictedNodes(): Promise<boolean>;
    destroy(): Promise<void>;
    private scheduleSync;
    private runSyncLoop;
    private isReady;
    private assertAcceptsWrites;
    private leaseKey;
    private registerLocal;
    private unregisterLocal;
    private queryClusterRestrictedNodes;
}
