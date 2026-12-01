export declare const ALLOWED_BOOLEAN_PUPPETEER_FLAGS: ReadonlySet<string>;
export declare const ALLOWED_VALUED_PUPPETEER_FLAGS: Readonly<Record<string, RegExp>>;
export declare function parsePuppeteerArgs(raw: string): string[];
export declare function validatePuppeteerArg(arg: string): string | null;
export declare function puppeteerArgsError(raw: string): string | null;
