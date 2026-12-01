import { INestApplication } from '@nestjs/common';
export interface DashboardSource {
    distDir: string;
    enabled: boolean;
}
export interface ConfigureAppOptions {
    dashboard?: DashboardSource;
    maxHeldBodyRequests?: number;
}
export declare const MAX_HELD_BODY_REQUESTS = 256;
export interface AppliedBodyCaps {
    bodyLimit: string;
    inflightBudgetBytes: number;
}
export declare function configureApp(app: INestApplication, options?: ConfigureAppOptions): AppliedBodyCaps;
