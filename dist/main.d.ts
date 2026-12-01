import './config/load-env';
export interface BootstrapShutdownTarget {
    listen(port: number | string): Promise<unknown>;
    close(): Promise<void>;
}
export interface BootstrapShutdownService {
    markShuttingDown(): void;
    isShuttingDown(): boolean;
    setShutdownCallback(cb: () => Promise<void>): void;
}
export declare function wireBootstrapShutdown(shutdownService: BootstrapShutdownService, getApp: () => BootstrapShutdownTarget | undefined): {
    listen(port: number | string): Promise<boolean>;
    closeAppOnce(): Promise<void>;
};
