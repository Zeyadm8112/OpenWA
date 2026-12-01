import type { IncomingHttpHeaders } from 'http';
export declare const BROWSER_SESSION_COOKIE_NAME = "openwa_session";
export declare const DASHBOARD_CSRF_HEADER = "x-requested-with";
export declare const DASHBOARD_CSRF_HEADER_VALUE = "OpenWA-Dashboard";
export declare const DEFAULT_BROWSER_SESSION_TTL_MS: number;
export declare const MIN_BROWSER_SESSION_TTL_MS: number;
export declare const MAX_BROWSER_SESSION_TTL_MS: number;
export declare function resolveBrowserSessionTtlMs(rawEnv?: string): number;
export declare function hashBrowserSessionToken(rawToken: string, pepper?: string): string;
export declare function firstHeaderValue(value: string | string[] | undefined): string | undefined;
export declare function extractBrowserSessionCookie(cookieHeader: string | string[] | undefined): string | undefined;
export declare function isCookieAuthDisallowedPath(rawPath: string | undefined): boolean;
export interface CookieRequestLike {
    secure?: boolean;
    ip?: string;
    socket?: {
        remoteAddress?: string;
    };
    headers: IncomingHttpHeaders | Record<string, string | string[] | undefined>;
}
export declare function rightmostHeaderEntry(value: string | string[] | undefined): string | undefined;
export declare function resolveEffectiveHost(req: CookieRequestLike, trustedProxies: string[]): string | undefined;
export declare function isHttpsTransportRequest(req: CookieRequestLike, trustedProxies: string[]): boolean;
export declare function isSecureCookieRequest(req: CookieRequestLike, trustedProxies: string[], secureOverride?: boolean): boolean;
export declare function formatSessionSetCookie(token: string, maxAgeSeconds: number, secure: boolean): string;
export declare function formatSessionClearCookie(secure: boolean): string;
export declare function isExplicitCorsOrigin(origin: string | undefined, corsOriginsEnv?: string, nodeEnv?: string): boolean;
export declare function isAllowedBrowserOrigin(origin: string | undefined, hostHeader: string | undefined, corsOriginsEnv?: string, nodeEnv?: string, requireOrigin?: boolean, expectedProtocol?: 'http:' | 'https:'): boolean;
export declare function isAllowedBrowserWsHandshake(req: CookieRequestLike, trustedProxies: string[], corsOriginsEnv?: string, nodeEnv?: string): boolean;
export declare function assertBrowserCsrfSafe(req: CookieRequestLike & {
    method?: string;
}, trustedProxies: string[]): void;
