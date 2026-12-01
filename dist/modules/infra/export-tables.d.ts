import type { MigrationTables } from './migration-tables.types';
import type { PluginConfigSchema } from '../../core/plugins/plugin.interfaces';
export interface ExportReadContext {
    includePluginSecrets: boolean;
    resolvePluginConfigSchema: (pluginId: string) => PluginConfigSchema | undefined;
}
export interface ExportTable<K extends keyof MigrationTables = keyof MigrationTables> {
    key: K;
    table: string;
    optional?: boolean;
    columns?: readonly string[];
    sessionFk?: boolean;
    afterRead?: (rows: MigrationTables[K], context?: ExportReadContext) => void;
    inlineMedia?: {
        bucket: 'messages' | 'messageBatches';
        recencyColumn: keyof MigrationTables[K][number] & string;
        payloadColumn: keyof MigrationTables[K][number] & string;
        newestFirst: (row: MigrationTables[K][number]) => number;
        strip: (row: MigrationTables[K][number], exceedsBudget: (encodedBytes: number) => boolean) => void;
    };
}
export type AnyExportTable = Omit<ExportTable, 'afterRead' | 'inlineMedia'> & {
    afterRead?: (rows: never[], context?: ExportReadContext) => void;
    inlineMedia?: {
        bucket: 'messages' | 'messageBatches';
        recencyColumn: string;
        payloadColumn: string;
        newestFirst: (row: never) => number;
        strip: (row: never, exceedsBudget: (encodedBytes: number) => boolean) => void;
    };
};
export declare const EXPORT_TABLES: AnyExportTable[];
export declare const EXPORT_TABLE_EXCLUSIONS: Readonly<Record<string, string>>;
