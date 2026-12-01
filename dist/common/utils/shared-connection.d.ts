import type { DataSource } from 'typeorm';
export declare const SHARED_CONNECTION_DIALECTS: Set<string>;
export declare const FOREIGN_TRANSACTION_WAIT_MS = 10000;
export declare function awaitNoOpenTransaction(dataSource: DataSource, boundMs?: number): Promise<boolean>;
export declare function selectOne(dataSource: DataSource): Promise<unknown>;
export interface SharedConnectionHold {
    asRestore<T>(work: () => Promise<T>): Promise<T>;
    asOwner<T>(work: () => Promise<T>): Promise<T>;
    release(): void;
}
export declare function sharedConnectionHeld(): Promise<void> | undefined;
export declare function holdSharedConnection(dataSource: DataSource, boundMs?: number): Promise<SharedConnectionHold | undefined>;
