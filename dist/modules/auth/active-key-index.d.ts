import { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Repository } from 'typeorm';
import type { IncomingHttpHeaders } from 'http';
import { ApiKey } from './entities/api-key.entity';
import { BrowserSession } from './entities/browser-session.entity';
export declare class ActiveKeyIndex implements OnApplicationBootstrap, OnModuleDestroy {
    private readonly apiKeyRepository;
    private readonly browserSessionRepository?;
    private readonly logger;
    private keys;
    private keysById;
    private sessions;
    private timer;
    private loading;
    private reloadAgain;
    private forcedAt;
    private destroyed;
    constructor(apiKeyRepository: Repository<ApiKey>, browserSessionRepository?: Repository<BrowserSession> | undefined);
    onApplicationBootstrap(): Promise<void>;
    onModuleDestroy(): void;
    refreshSoon(): void;
    refresh(): Promise<void>;
    recognise(headers: IncomingHttpHeaders, clientIp: string, path?: string): string | undefined;
    isUnrestrictedAdmin(headers: IncomingHttpHeaders, clientIp: string, path?: string): boolean;
    private isKeyUsable;
    private load;
}
