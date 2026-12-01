import { type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { ShutdownService } from '../../common/services/shutdown.service';
import { AuditService } from '../audit/audit.service';
import { SessionService } from '../session/session.service';
import { LidMappingStoreService } from '../../engine/identity/lid-mapping-store.service';
import { ChatStateStoreService } from '../../engine/adapters/baileys-chat-state-store.service';
import { BaileysMessageStoreService } from '../../engine/adapters/baileys-message-store.service';
import { SessionOwnershipService } from '../session/session-ownership.service';
import type { MigrationTables, TableCounts } from './migration-tables.types';
export interface SessionOwnershipRow {
    id: string;
    nodeId: string | null;
    claimedAt: unknown;
    leaseExpiresAt: unknown;
    nodeUrl: string | null;
}
export declare function restoreSessionOwnership(preserved: SessionOwnershipRow[] | null, insert: (text: string, params: unknown[]) => Promise<unknown>, readAt: Date, now?: Date): Promise<void>;
export declare function sqliteDatetimeColumns(dataSource: DataSource): Map<keyof MigrationTables, string[]>;
export declare function toSqliteDatetime(value: unknown): unknown;
interface InlineMediaKey {
    id: unknown;
    payloadBytes: number | string | null;
}
interface OrderedKey extends InlineMediaKey {
    recency: number;
    position: number;
}
export declare function newestFirstWindows(scanKeys: () => Promise<AsyncIterable<unknown[]>>, recencyOf: (key: unknown) => number, window: number): AsyncGenerator<OrderedKey[], void, undefined>;
export interface InfraExportDataResult {
    exportedAt: string;
    dataDbType: string;
    tables: MigrationTables;
    counts: TableCounts;
    skippedTables: string[];
    omittedInlineMedia: {
        messages: number;
        messageBatches: number;
    };
}
export interface InfraImportDataResult {
    imported: boolean;
    counts: TableCounts;
    warnings: string[];
    notices: string[];
    restartRequired: boolean;
    orphanedEngines: string[];
    stoppedOrphanEngines: string[];
    failedOrphanEngines: string[];
}
export declare class InfraDataService implements OnApplicationBootstrap, OnModuleDestroy {
    private readonly configService;
    private readonly dataDataSource;
    private readonly auditService?;
    private readonly sessionService?;
    private readonly lidMappingStore?;
    private readonly ownership?;
    private readonly chatStateStore?;
    private readonly moduleRef?;
    private readonly shutdown?;
    private readonly baileysMessageStore?;
    private readonly logger;
    private importInFlight;
    private exportInFlight;
    private openSnapshot?;
    private openingSnapshot?;
    private readonly stopping;
    private restoring?;
    constructor(configService: ConfigService, dataDataSource: DataSource, auditService?: AuditService | undefined, sessionService?: SessionService | undefined, lidMappingStore?: LidMappingStoreService | undefined, ownership?: SessionOwnershipService | undefined, chatStateStore?: ChatStateStoreService | undefined, moduleRef?: ModuleRef | undefined, shutdown?: ShutdownService | undefined, baileysMessageStore?: BaileysMessageStoreService | undefined);
    onApplicationBootstrap(): Promise<void>;
    onModuleDestroy(): Promise<void>;
    private closeStoppedSnapshot;
    private assertExportRegistryMatchesMetadata;
    exportData(options?: {
        includePluginSecrets?: boolean;
        signal?: AbortSignal;
    }): AsyncGenerator<string, void, undefined>;
    private resolvePluginConfigSchema;
    private runExport;
    private writeTables;
    private unlinkedRowHider;
    private rowsOfArchivedSessions;
    private planInlineMediaTable;
    private readInlineMediaRows;
    private readRowsById;
    importData(data: {
        tables: Partial<MigrationTables>;
        force?: boolean;
        stopOrphans?: boolean;
    }): Promise<InfraImportDataResult>;
    private restoresOnOwnConnection;
    private openRestoreSource;
    private checkpointRestore;
    private runImport;
}
export {};
