import { type Client } from 'whatsapp-web.js';
import { type SerializedWid } from '../types/whatsapp-web-js.types';
import { type WwebjsEngineHost } from './wwebjs-host';
export interface WwebjsDropLogger {
    debug: (message: string, meta?: Record<string, unknown>) => void;
}
export interface WwebjsEntryProbe {
    id?: SerializedWid | string;
    type: string;
    body?: string;
    hasMedia?: boolean;
}
export declare function isNotice(msg: WwebjsEntryProbe, logger?: WwebjsDropLogger): boolean;
export declare function isUnlistedContentless(msg: WwebjsEntryProbe, logger?: WwebjsDropLogger): boolean;
export declare function registerWwebjsMessageEvents(client: Client, host: WwebjsEngineHost): void;
