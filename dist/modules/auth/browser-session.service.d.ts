import { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { Repository } from 'typeorm';
import { BrowserSession } from './entities/browser-session.entity';
import { ApiKey } from './entities/api-key.entity';
import { AuthService } from './auth.service';
import { ActiveKeyIndex } from './active-key-index';
export declare const MAX_BROWSER_SESSIONS_PER_KEY = 25;
export declare const MAX_BROWSER_SESSIONS_GLOBAL = 10000;
export interface ValidatedBrowserSession {
    session: BrowserSession;
    apiKey: ApiKey;
}
export declare class BrowserSessionService implements OnApplicationBootstrap, OnModuleDestroy {
    private readonly sessionRepository;
    private readonly authService;
    private readonly moduleRef?;
    private readonly keyIndex?;
    private readonly configService?;
    private readonly logger;
    private pruneTimer?;
    private readonly maxSessionsPerKey;
    private readonly maxSessionsGlobal;
    private lastIssuedAtMs;
    constructor(sessionRepository: Repository<BrowserSession>, authService: AuthService, moduleRef?: ModuleRef | undefined, keyIndex?: ActiveKeyIndex | undefined, configService?: ConfigService | undefined);
    onApplicationBootstrap(): void;
    onModuleDestroy(): void;
    createSession(apiKey: ApiKey): Promise<{
        token: string;
        session: BrowserSession;
        ttlMs: number;
    }>;
    private enforceSessionCaps;
    validateSessionToken(rawToken: string, clientIp?: string, sessionId?: string, opts?: {
        recordUsage?: boolean;
    }): Promise<ValidatedBrowserSession>;
    validateSessionById(browserSessionId: string, clientIp?: string, sessionId?: string, opts?: {
        recordUsage?: boolean;
    }): Promise<ValidatedBrowserSession>;
    revokeByToken(rawToken: string): Promise<BrowserSession | null>;
    revokeByApiKeyId(apiKeyId: string): Promise<void>;
    pruneExpired(now?: Date): Promise<number>;
    private verifySessionAndApiKey;
    private evictSessionSockets;
}
