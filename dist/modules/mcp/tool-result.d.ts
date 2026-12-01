import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
export declare const DEFAULT_MCP_MAX_RESULT_BYTES = 100000;
export declare const INLINE_RESULT_MAX_BYTES: number;
export declare function readMaxResultBytes(env?: NodeJS.ProcessEnv): number;
export declare function capToolError(result: CallToolResult, maxResultBytes: number): CallToolResult;
export interface SmartToolResultOptions {
    untrustedContent?: boolean;
}
export declare function smartToolResult(data: string | object | object[], maxResultBytes?: number, options?: SmartToolResultOptions): CallToolResult;
export declare function jsonToolResult(data: object, isError?: boolean): CallToolResult;
export declare const TOOL_ERROR_TEXT_MAX_CHARS = 4096;
export declare function handleToolError(error: unknown): CallToolResult;
