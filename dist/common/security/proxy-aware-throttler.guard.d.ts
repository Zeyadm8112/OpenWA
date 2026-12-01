import { ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { ThrottlerGuard, type ThrottlerLimitDetail, type ThrottlerModuleOptions, type ThrottlerStorage } from '@nestjs/throttler';
export declare class ProxyAwareThrottlerGuard extends ThrottlerGuard {
    private readonly configService?;
    private warnedSharedProxyBucket;
    constructor(options: ThrottlerModuleOptions, storageService: ThrottlerStorage, reflector: Reflector, configService?: ConfigService | undefined);
    private resolveProxySecret;
    protected getTracker(req: Record<string, unknown>): Promise<string>;
    protected shouldSkip(context: ExecutionContext): Promise<boolean>;
    protected throwThrottlingException(context: ExecutionContext, throttlerLimitDetail: ThrottlerLimitDetail): Promise<void>;
}
