import { type Dispatcher } from 'undici';
export declare const SOCKS_CONNECT_TIMEOUT_MS = 10000;
export interface ProxyDispatcherOptions {
    pinnedAddresses?: string[];
    signal?: AbortSignal;
}
export declare function createProxyDispatcher(proxyUrl: string, options?: ProxyDispatcherOptions): Dispatcher;
export declare function urlFetchProxy(sessionProxyUrl: string | undefined): string | undefined;
export declare function hasUnauthenticatableSocks4Credentials(proxyUrl: string): boolean;
