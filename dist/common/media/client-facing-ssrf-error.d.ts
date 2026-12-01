import { SsrfBlockedError } from '../security/ssrf-guard';
export declare function logSsrfRefusal(error: SsrfBlockedError): void;
export declare function clientFacingSsrfError(error: unknown): unknown;
