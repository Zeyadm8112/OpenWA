import { BeforeApplicationShutdown, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
export declare function tightenSqliteFilePermissions(paths: string[], warn: (message: string) => void): string[];
export declare class SqlitePermissionsBoot implements OnApplicationBootstrap, BeforeApplicationShutdown {
    private readonly config;
    private readonly mainDataSource?;
    private readonly dataDataSource?;
    private readonly logger;
    constructor(config: ConfigService, mainDataSource?: DataSource | undefined, dataDataSource?: DataSource | undefined);
    onApplicationBootstrap(): void;
    beforeApplicationShutdown(): Promise<void>;
}
