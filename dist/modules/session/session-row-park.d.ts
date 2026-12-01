import { type Repository } from 'typeorm';
import { Session, SessionStatus } from './entities/session.entity';
import { type RecoveryLoss, type RecoveryQueue, type RecoveryRecord } from '../../common/utils/recovery-queue';
import { type createLogger } from '../../common/services/logger.service';
import type { SessionOwnershipService } from './session-ownership.service';
export type SessionRowField = 'status' | 'phone' | 'desiredState';
export interface SessionRowWrite {
    field: SessionRowField;
    moves: Array<[string | null, string | null]>;
    blind?: boolean;
    with?: {
        connectedAt?: string;
        lastActiveAt?: string;
        pushName?: string;
    };
    owners?: Array<string | null>;
}
export declare const STOP_MOVES: SessionRowWrite['moves'];
export declare const LIVE_WRITE_WAIT_MS = 5000;
export declare class KeptRowWrite implements RecoveryRecord {
    readonly key: string;
    readonly sessionId: string;
    readonly write: SessionRowWrite;
    readonly since: number;
    private readonly rows;
    readonly claim?: (() => boolean) | undefined;
    readonly lane: "session";
    restored: boolean;
    private readonly size;
    constructor(key: string, sessionId: string, write: SessionRowWrite, since: number, rows: SessionRows, claim?: (() => boolean) | undefined);
    bytes(): number;
    ageCapped(): boolean;
    retry(): Promise<boolean>;
    lost(reason: RecoveryLoss): void;
    dropped(): void;
}
export interface SessionRowsDeps {
    repository: Repository<Session>;
    queue?: RecoveryQueue;
    ownership?: Pick<SessionOwnershipService, 'nodeId' | 'captureClaim'>;
    logger: ReturnType<typeof createLogger>;
    announce(sessionId: string, status: SessionStatus): void;
}
export declare class SessionRows {
    private readonly deps;
    private readonly known;
    private readonly pending;
    private readonly writing;
    private readonly trying;
    private readonly open;
    private readonly lastBegun;
    constructor(deps: SessionRowsDeps);
    owners(): Array<string | null> | undefined;
    begin(sessionId: string, field: SessionRowField): {
        wait?: Promise<void>;
        end(): void;
    };
    kept(sessionId: string, field: SessionRowField): KeptRowWrite | undefined;
    landed(sessionId: string, field: SessionRowField, value: string | null, superseded: KeptRowWrite | undefined): void;
    follow(sessionId: string, write: SessionRowWrite): void;
    mark(sessionId: string): number;
    saw(sessionId: string, row: Pick<Session, 'status' | 'phone'>, mark: number): void;
    keep(sessionId: string, write: SessionRowWrite, error: unknown): boolean;
    keepSet(sessionId: string, field: 'status' | 'phone', value: string | null, error: unknown, rest?: Pick<SessionRowWrite, 'with' | 'owners'>): boolean;
    keptStop(sessionId: string): boolean;
    takeClear(sessionId: string): boolean;
    pushNameWritten(sessionId: string): void;
    forget(sessionId: string): void;
    restored(sessionId: string): void;
    landKept(sessionId: string): Promise<boolean>;
    keptSessions(): string[];
    landRestored(): Promise<void>;
    apply(record: KeptRowWrite): Promise<boolean>;
    private land;
    released(record: KeptRowWrite, reason?: RecoveryLoss): void;
    private note;
    private remember;
    private restore;
}
