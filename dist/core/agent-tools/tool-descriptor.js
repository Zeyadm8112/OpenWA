"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sessionIdSchema = void 0;
exports.refuseUnknownArguments = refuseUnknownArguments;
exports.defineTool = defineTool;
const zod_1 = require("zod");
const session_id_pipe_1 = require("../../modules/session/session-id.pipe");
exports.sessionIdSchema = zod_1.z
    .string()
    .min(1)
    .max(session_id_pipe_1.MAX_SESSION_ID_LENGTH)
    .regex(/^[A-Za-z0-9-]+$/, 'a session id holds only letters, digits and hyphens')
    .describe('Session UUID (the session id, not the name)');
const UNKNOWN_KEYS_SHOWN = 5;
const UNKNOWN_KEY_MAX_CHARS = 64;
function unknownKeysMessage(keys) {
    const shown = keys
        .slice(0, UNKNOWN_KEYS_SHOWN)
        .map(key => JSON.stringify(key.length > UNKNOWN_KEY_MAX_CHARS ? `${key.slice(0, UNKNOWN_KEY_MAX_CHARS)}...` : key));
    const more = keys.length > shown.length ? ` (and ${keys.length - shown.length} more)` : '';
    return `Unrecognized key${keys.length === 1 ? '' : 's'}: ${shown.join(', ')}${more}`;
}
const unknownKeysError = ((issue) => issue.code === 'unrecognized_keys' && issue.keys
    ? unknownKeysMessage(issue.keys)
    : undefined);
function refuseUnknownArguments(schema) {
    if (!(schema instanceof zod_1.z.ZodObject))
        return schema;
    const object = schema;
    return object.clone({ ...object.def, catchall: zod_1.z.never(), error: unknownKeysError });
}
function defineTool(descriptor) {
    return { ...descriptor, inputSchema: refuseUnknownArguments(descriptor.inputSchema) };
}
//# sourceMappingURL=tool-descriptor.js.map