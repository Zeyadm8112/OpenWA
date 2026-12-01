import type * as BaileysLib from '@whiskeysockets/baileys';
import type { USyncQueryResult, WASocket } from '@whiskeysockets/baileys';
export declare function phoneLidQuery(library: typeof BaileysLib, phone: string): BaileysLib.USyncQuery;
export declare function lidOfPhone(result: USyncQueryResult | undefined, phone: string): string | null;
export declare function queryLidPhone(socket: WASocket, library: typeof BaileysLib, phone: string, lid: string, budgetMs: number): Promise<boolean>;
