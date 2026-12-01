export declare const SANDBOX_LOG_MAX_LINES_PER_WINDOW: number;
export declare class WorkerLogLimiter {
    private readonly note;
    private readonly now;
    private windowStart;
    private count;
    private dropped;
    constructor(note: (message: string) => void, now?: () => number);
    admit(): boolean;
}
