export declare const MAX_BODY_ARRAY_LENGTH = 10000;
export declare const MAX_BODY_OBJECT_KEYS = 1000;
export declare const MAX_BODY_ENTRIES = 250000;
export type BodyWidthLimit = 'array' | 'object' | 'total';
export interface BodyWidthLimits {
    maxArrayLength?: number;
    maxObjectKeys?: number;
    maxEntries?: number;
}
export declare const BODY_WIDTH_MESSAGES: Record<BodyWidthLimit, string>;
export declare function exceededBodyWidth(value: unknown, limits?: BodyWidthLimits): BodyWidthLimit | undefined;
