"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.InfraDataController = void 0;
const node_stream_1 = require("node:stream");
const common_1 = require("@nestjs/common");
const swagger_1 = require("@nestjs/swagger");
const infra_response_dto_1 = require("./dto/infra-response.dto");
const import_data_dto_1 = require("./dto/import-data.dto");
const auth_decorators_1 = require("../auth/decorators/auth.decorators");
const api_key_permissions_1 = require("../auth/api-key-permissions");
const api_key_entity_1 = require("../auth/entities/api-key.entity");
const infra_data_service_1 = require("./infra-data.service");
const logger_service_1 = require("../../common/services/logger.service");
const EXPORT_READER_IDLE_MS = 600_000;
const EXPORT_MAX_DURATION_MS = 60 * 60_000;
let InfraDataController = class InfraDataController {
    infraData;
    logger = (0, logger_service_1.createLogger)('InfraDataController');
    constructor(infraData) {
        this.infraData = infraData;
    }
    async exportData(includePluginSecrets, res) {
        let includeSecrets = false;
        if (includePluginSecrets !== undefined) {
            if (includePluginSecrets === 'true') {
                includeSecrets = true;
            }
            else if (includePluginSecrets === 'false') {
                includeSecrets = false;
            }
            else {
                throw new common_1.BadRequestException('includePluginSecrets must be "true" or "false"');
            }
        }
        const stop = new AbortController();
        let readerIdle;
        const deadline = setTimeout(() => stop.abort(new common_1.ServiceUnavailableException({
            statusCode: 503,
            error: 'Service Unavailable',
            message: 'The export did not finish within 60 minutes. Back the database up with scripts/backup.sh instead.',
            code: 'EXPORT_TIMED_OUT',
        })), EXPORT_MAX_DURATION_MS).unref();
        const settle = () => {
            clearTimeout(deadline);
            clearTimeout(readerIdle);
        };
        res?.once('close', () => stop.abort(new common_1.HttpException('Client Closed Request', 499)));
        const pieces = this.infraData.exportData({ includePluginSecrets: includeSecrets, signal: stop.signal });
        let first = pieces.next();
        await first.catch((error) => {
            settle();
            throw error;
        });
        const body = node_stream_1.Readable.from({
            [Symbol.asyncIterator]: () => ({
                next: async () => {
                    clearTimeout(readerIdle);
                    const step = await (first ?? pieces.next());
                    first = undefined;
                    if (step.done) {
                        settle();
                    }
                    else {
                        readerIdle = setTimeout(() => stop.abort(new Error('The export reader took nothing for too long')), EXPORT_READER_IDLE_MS).unref();
                    }
                    return step;
                },
                return: () => {
                    settle();
                    return pieces.return();
                },
            }),
        }, { objectMode: false });
        stop.signal.addEventListener('abort', () => body.destroy(stop.signal.reason));
        const file = new common_1.StreamableFile(body, { type: 'application/json; charset=utf-8' });
        const endResponse = file.errorHandler;
        return file.setErrorHandler((error, response) => {
            if (response.destroyed)
                return;
            if (!response.headersSent || !res?.socket)
                return endResponse(error, response);
            this.logger.error('A data export failed after its first bytes were sent', String(error));
            res.socket.resetAndDestroy();
        });
    }
    async importData(data) {
        return this.infraData.importData(data);
    }
};
exports.InfraDataController = InfraDataController;
__decorate([
    (0, auth_decorators_1.Capability)(api_key_permissions_1.ApiKeyCapability.INFRA_WRITE),
    (0, common_1.Get)('export-data'),
    (0, auth_decorators_1.RequireRole)(api_key_entity_1.ApiKeyRole.ADMIN),
    (0, swagger_1.ApiOperation)({ summary: 'Export all data from Data DB for migration' }),
    (0, swagger_1.ApiQuery)({
        name: 'includePluginSecrets',
        required: false,
        type: Boolean,
        description: 'Include plaintext plugin instance ingress secrets, verify tokens, and secret config fields (default: false)',
    }),
    (0, swagger_1.ApiResponse)({ status: 200, description: 'Exported data as JSON', type: infra_response_dto_1.InfraExportDataResponseDto }),
    (0, swagger_1.ApiResponse)({
        status: 400,
        description: 'Invalid query parameter: includePluginSecrets must be "true" or "false".',
    }),
    (0, swagger_1.ApiResponse)({
        status: 409,
        description: 'Refused, with the reason in `code`. IMPORT_ALREADY_RUNNING: a data import is running; export after it finishes. EXPORT_IN_PROGRESS: another export is still being downloaded; one runs at a time.',
    }),
    (0, swagger_1.ApiResponse)({
        status: 503,
        description: 'Refused with code EXPORT_TIMED_OUT: the export had not sent its first byte 60 minutes after the request. Back the database up with scripts/backup.sh instead. Refused with code EXPORT_STOPPED: the gateway stopped before the export sent its first byte, ending and removing a copy of the database written for it; export again once it is back.',
    }),
    (0, swagger_1.ApiResponse)({
        status: 507,
        description: 'Refused with code EXPORT_NO_ROOM_FOR_SNAPSHOT before anything was read: a SQLite database that is not in WAL mode is exported from a copy written beside it, and the volume has no room for one that leaves a tenth of the database, at least 256 MiB, free for the database to go on writing. The message names the bytes the copy needs, that headroom and the bytes free.',
    }),
    __param(0, (0, common_1.Query)('includePluginSecrets')),
    __param(1, (0, common_1.Res)({ passthrough: true })),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [String, Object]),
    __metadata("design:returntype", Promise)
], InfraDataController.prototype, "exportData", null);
__decorate([
    (0, auth_decorators_1.Capability)(api_key_permissions_1.ApiKeyCapability.INFRA_WRITE),
    (0, common_1.Post)('import-data'),
    (0, common_1.HttpCode)(common_1.HttpStatus.OK),
    (0, auth_decorators_1.RequireRole)(api_key_entity_1.ApiKeyRole.ADMIN),
    (0, swagger_1.ApiOperation)({ summary: 'Import data to Data DB (replaces existing data)' }),
    (0, swagger_1.ApiBody)({ description: 'Exported data from export-data endpoint', type: import_data_dto_1.ImportDataDto }),
    (0, swagger_1.ApiResponse)({ status: 200, description: 'Data imported successfully', type: infra_response_dto_1.InfraImportDataResponseDto }),
    (0, swagger_1.ApiResponse)({
        status: 400,
        description: 'Body rejected before the restore ran: `tables` absent or not an object, a table whose value is not an array of rows, a row that is not an object (`null`, a bare string, a nested array), a flag spelled as anything but a boolean or exact `true`/`false`, or a property this route does not accept. Nothing was written. Field-level detail is suppressed in production unless VALIDATION_ERROR_DETAIL=true.',
    }),
    (0, swagger_1.ApiResponse)({
        status: 409,
        description: 'Refused, with the reason in `code`. IMPORT_ALREADY_RUNNING: another import is running — wait for it. EXPORT_IN_PROGRESS: a data export is running; wait for it. IMPORT_NESTED_TRANSACTION: another database transaction holds this connection, so a restore could not be made durable — retry with nothing else in flight. IMPORT_WOULD_ORPHAN_ENGINES: sessions the backup would remove are running, starting or waiting to relaunch here — retry with stopOrphans=true to stop them in-request, or force=true to proceed and restart after. Only the last of these is retryable with stopOrphans; the others leave nothing to decide',
    }),
    (0, swagger_1.ApiResponse)({
        status: 413,
        description: 'Body refused before it was parsed. Above `BODY_SIZE_LIMIT` or half the in-flight body budget: raise the limit. With code IMPORT_TOO_LARGE: the body is within the limit, but this process has no memory to restore it. The body is decoded to one string and parsed whole, which takes about 2.2 bytes of heap per byte of a backup all in ASCII, so before the body is read one above the free heap divided by 2.5, or above 536870888 bytes, is refused. A body with any character outside ASCII decodes to two bytes a character, so once read it is refused above the free heap divided by 4. The message names both figures; nothing was written. A caller without an admin key that no session or chat restriction or blocked capability limits (the only kind the route accepts) is refused above 26214400 bytes whatever the memory, and is not told the figures. A body without Content-Length counts as BODY_SIZE_LIMIT long; when that is above the limit, the message says the length is needed.',
    }),
    (0, swagger_1.ApiResponse)({
        status: 503,
        description: 'Refused with code IMPORT_STOPPED: the gateway stopped while a SQLite restore ran, and the restore was rolled back, so the data is as it was. Restore again once the gateway is back.',
    }),
    __param(0, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [import_data_dto_1.ImportDataDto]),
    __metadata("design:returntype", Promise)
], InfraDataController.prototype, "importData", null);
exports.InfraDataController = InfraDataController = __decorate([
    (0, swagger_1.ApiTags)('infrastructure'),
    (0, common_1.Controller)('infra'),
    (0, auth_decorators_1.RequireUnrestrictedKey)(),
    __metadata("design:paramtypes", [infra_data_service_1.InfraDataService])
], InfraDataController);
//# sourceMappingURL=infra-data.controller.js.map