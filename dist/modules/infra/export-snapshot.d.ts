import { HttpException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { LoggerService } from '../../common/services/logger.service';
export interface ExportSnapshot {
    readonly at: Date;
    readonly failedStatementAborts: boolean;
    placeholder(position: number): string;
    query<T = unknown[]>(sql: string, params?: unknown[]): Promise<T>;
    scan(sql: string, rows: number): Promise<AsyncGenerator<unknown[], void, undefined>>;
    close(completed: boolean): Promise<void>;
}
export declare class ExportSnapshotNoRoomException extends HttpException {
    constructor(directory: string, neededBytes: number, freeBytes?: number);
}
export declare function openExportSnapshot(dataSource: DataSource, signal?: AbortSignal): Promise<ExportSnapshot>;
export declare function sweepExportSnapshotCopies(dataSource: DataSource, logger: LoggerService): Promise<void>;
