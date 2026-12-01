import type { RecoveryLoss, RecoveryRecord } from '../../common/utils/recovery-queue';
import type { MessageEngineRef } from '../message/entities/message.entity';
export interface ParkedDispatchSteps {
    dispatch(parked: ParkedDispatch): Promise<void>;
    released(parked: ParkedDispatch, reason?: RecoveryLoss): void;
}
export declare class ParkedDispatch implements RecoveryRecord {
    readonly key: string;
    readonly sessionId: string;
    readonly event: string;
    data: Record<string, unknown>;
    readonly occurrenceId: string;
    readonly engineRef: MessageEngineRef | null;
    readonly only: string | null;
    readonly since: number;
    private readonly steps;
    readonly lane: "dispatch";
    private size;
    constructor(key: string, sessionId: string, event: string, data: Record<string, unknown>, occurrenceId: string, engineRef: MessageEngineRef | null, only: string | null, since: number, steps: ParkedDispatchSteps);
    bytes(): number;
    measure(): void;
    ageCapped(): boolean;
    retry(): Promise<boolean>;
    lost(reason: RecoveryLoss): void;
    dropped(): void;
}
