export type SqliteJournalMode = 'WAL' | 'DELETE';
export interface BetterSqlite3Like {
    pragma(source: string, options?: {
        simple?: boolean;
    }): unknown;
}
export declare function resolveSqliteJournalMode(raw?: string): SqliteJournalMode;
export declare function parseStrictSqliteJournalMode(raw?: string): SqliteJournalMode;
export declare function createSqlitePrepareDatabase(dbPath: string, journalMode?: SqliteJournalMode): (db: BetterSqlite3Like) => void;
