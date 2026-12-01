import { type DataSource } from 'typeorm';
export declare function markConnectFailures(dataSource: DataSource): void;
export declare function isDatabaseError(err: unknown): boolean;
export declare function isUniqueViolation(err: unknown): boolean;
export declare function isMissingTableError(err: unknown): boolean;
export declare function isTransientDbError(err: unknown): boolean;
