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
exports.SqlitePermissionsBoot = void 0;
exports.tightenSqliteFilePermissions = tightenSqliteFilePermissions;
const fs_1 = require("fs");
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const typeorm_1 = require("@nestjs/typeorm");
const logger_service_1 = require("../common/services/logger.service");
const SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal'];
function tightenSqliteFilePermissions(paths, warn) {
    const tightened = [];
    for (const path of paths) {
        for (const candidate of [path, ...SIDECAR_SUFFIXES.map(suffix => `${path}${suffix}`)]) {
            if (!(0, fs_1.existsSync)(candidate))
                continue;
            try {
                (0, fs_1.chmodSync)(candidate, 0o600);
                tightened.push(candidate);
            }
            catch (error) {
                warn(`Could not tighten ${candidate} to owner-only permissions: ` +
                    `${error instanceof Error ? error.message : String(error)}`);
            }
        }
    }
    return tightened;
}
let SqlitePermissionsBoot = class SqlitePermissionsBoot {
    config;
    mainDataSource;
    dataDataSource;
    logger = (0, logger_service_1.createLogger)('SqlitePermissions');
    constructor(config, mainDataSource, dataDataSource) {
        this.config = config;
        this.mainDataSource = mainDataSource;
        this.dataDataSource = dataDataSource;
    }
    onApplicationBootstrap() {
        const paths = [this.config.get('database.database', './data/main.sqlite')];
        if (this.config.get('dataDatabase.type', 'sqlite') !== 'postgres') {
            paths.push(this.config.get('dataDatabase.database', './data/openwa.sqlite'));
        }
        tightenSqliteFilePermissions(paths, message => this.logger.warn(message));
    }
    async beforeApplicationShutdown() {
        if (this.config.get('database.journalMode', 'WAL') !== 'WAL')
            return;
        const connections = [
            ['main', this.mainDataSource],
            ['data', this.dataDataSource],
        ];
        for (const [label, ds] of connections) {
            if (!ds || !ds.isInitialized)
                continue;
            if (ds.options.type !== 'better-sqlite3')
                continue;
            if (String(ds.options.database ?? '').trim() === ':memory:')
                continue;
            try {
                const result = await ds.query('PRAGMA wal_checkpoint(TRUNCATE)');
                const row = Array.isArray(result) ? result[0] : undefined;
                if (row) {
                    const busy = typeof row.busy === 'number' ? row.busy : 0;
                    const log = typeof row.log === 'number' ? row.log : 0;
                    const checkpointed = typeof row.checkpointed === 'number' ? row.checkpointed : 0;
                    if (busy !== 0 || checkpointed < log) {
                        this.logger.warn(`SQLite WAL checkpoint on shutdown was incomplete for ${label} connection ` +
                            `(busy=${busy}, checkpointed=${checkpointed}, log=${log})`);
                    }
                }
            }
            catch (error) {
                this.logger.warn(`Could not checkpoint SQLite WAL for ${label} connection on shutdown: ` +
                    `${error instanceof Error ? error.message : String(error)}`);
            }
        }
    }
};
exports.SqlitePermissionsBoot = SqlitePermissionsBoot;
exports.SqlitePermissionsBoot = SqlitePermissionsBoot = __decorate([
    (0, common_1.Injectable)(),
    __param(1, (0, common_1.Optional)()),
    __param(1, (0, typeorm_1.InjectDataSource)('main')),
    __param(2, (0, common_1.Optional)()),
    __param(2, (0, typeorm_1.InjectDataSource)('data')),
    __metadata("design:paramtypes", [config_1.ConfigService, Function, Function])
], SqlitePermissionsBoot);
//# sourceMappingURL=sqlite-file-permissions.js.map