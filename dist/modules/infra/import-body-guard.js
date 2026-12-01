"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.refuseUnrestorableImport = refuseUnrestorableImport;
exports.refuseUnrestorableImportBody = refuseUnrestorableImportBody;
const node_buffer_1 = require("node:buffer");
const node_v8_1 = require("node:v8");
const common_1 = require("@nestjs/common");
const inflight_body_budget_1 = require("../../config/inflight-body-budget");
const RESTORE_HEAP_PER_ONE_BYTE_TEXT_BYTE = 2.5;
const RESTORE_HEAP_PER_OTHER_BYTE = 4;
const ALWAYS_ACCEPTED_BYTES = (0, inflight_body_budget_1.parseBodyLimitBytes)('25mb');
const RESTORE_ADVICE = 'Raise the memory of the process, or restore a copy made by scripts/backup.sh with scripts/restore.sh instead.';
const isImport = (req) => req.method === 'POST' && req.path.replace(/\/+$/, '').toLowerCase() === '/api/infra/import-data';
function restorableBytes(heapPerByte) {
    const heap = (0, node_v8_1.getHeapStatistics)();
    return Math.max(ALWAYS_ACCEPTED_BYTES, Math.min(node_buffer_1.constants.MAX_STRING_LENGTH, Math.floor((heap.heap_size_limit - heap.used_heap_size) / heapPerByte)));
}
function decodesToOneByteText(body) {
    if ((0, node_buffer_1.isAscii)(body))
        return true;
    if (!(0, node_buffer_1.isUtf8)(body))
        return false;
    for (let i = 0; i < body.length; i++)
        if (body[i] >= 0xc4)
            return false;
    return true;
}
function refuseUnrestorableImport(bodyLimitBytes, mayRestore) {
    return (req, res, next) => {
        if (!isImport(req))
            return next();
        const declared = Number(req.headers['content-length'] ?? Number.NaN);
        const bytes = Number.isFinite(declared) ? declared : bodyLimitBytes;
        if (bytes <= ALWAYS_ACCEPTED_BYTES)
            return next();
        const judge = (allowed) => {
            let message = `A backup above ${ALWAYS_ACCEPTED_BYTES} bytes is read only from a caller with an admin API key ` +
                'that no session or chat restriction or blocked capability limits.';
            if (allowed) {
                const limit = restorableBytes(RESTORE_HEAP_PER_ONE_BYTE_TEXT_BYTE);
                if (bytes <= limit)
                    return next();
                message = Number.isFinite(declared)
                    ? `The backup is ${bytes} bytes, and with the memory this process has free it can restore at most ` +
                        `${limit}. ${RESTORE_ADVICE}`
                    : 'The backup was sent without a Content-Length, so its size cannot be checked against the memory ' +
                        'this process has free before it is read. Send it with its length: curl --data-binary @file does.';
            }
            res
                .status(413)
                .set('Connection', 'close')
                .json({ statusCode: 413, error: 'Payload Too Large', message, code: 'IMPORT_TOO_LARGE' });
        };
        const allowed = mayRestore(req);
        if (typeof allowed === 'boolean')
            judge(allowed);
        else
            void allowed.then(judge, next);
    };
}
function refuseUnrestorableImportBody(req, body) {
    if (body.length <= ALWAYS_ACCEPTED_BYTES || !isImport(req))
        return;
    const oneByte = decodesToOneByteText(body);
    const limit = restorableBytes(oneByte ? RESTORE_HEAP_PER_ONE_BYTE_TEXT_BYTE : RESTORE_HEAP_PER_OTHER_BYTE);
    if (body.length <= limit)
        return;
    const message = oneByte
        ? `The backup is ${body.length} bytes, and with the memory this process has free it can restore at most ` +
            `${limit}. ${RESTORE_ADVICE}`
        : `The backup is ${body.length} bytes and holds characters outside Latin-1, so a restore keeps its text at ` +
            `two bytes a character: with the memory this process has free it can restore at most ${limit} bytes of ` +
            `such a backup. ${RESTORE_ADVICE}`;
    throw new common_1.HttpException({ statusCode: common_1.HttpStatus.PAYLOAD_TOO_LARGE, error: 'Payload Too Large', message, code: 'IMPORT_TOO_LARGE' }, common_1.HttpStatus.PAYLOAD_TOO_LARGE);
}
//# sourceMappingURL=import-body-guard.js.map