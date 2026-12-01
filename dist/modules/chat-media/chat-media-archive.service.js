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
exports.ChatMediaArchiveService = exports.DEFAULT_ARCHIVE_MAX_BYTES = exports.CHAT_MEDIA_PREFIX = void 0;
const promises_1 = require("node:timers/promises");
const common_1 = require("@nestjs/common");
const typeorm_1 = require("@nestjs/typeorm");
const config_1 = require("@nestjs/config");
const typeorm_2 = require("typeorm");
const crypto_1 = require("crypto");
const message_entity_1 = require("../message/entities/message.entity");
const message_metadata_1 = require("../message/message-metadata");
const storage_service_1 = require("../../common/storage/storage.service");
const orphan_sweep_1 = require("../../common/storage/orphan-sweep");
const concurrency_limiter_1 = require("../../common/utils/concurrency-limiter");
const guarded_interval_1 = require("../../common/utils/guarded-interval");
const mime_ext_1 = require("../../common/media/mime-ext");
const logger_service_1 = require("../../common/services/logger.service");
const shutdown_budget_1 = require("../../common/services/shutdown-budget");
const ARCHIVE_CONCURRENCY = 4;
const MAX_SQLITE_INLINE_CAS_CHARS = 65_536;
const SQLITE_DATA_SLICE_LEN = 128;
const ARCHIVE_CAS_MAX_ATTEMPTS = 3;
function countCodePoints(str) {
    let count = 0;
    for (let i = 0; i < str.length;) {
        const point = str.codePointAt(i);
        i += point !== undefined && point > 0xffff ? 2 : 1;
        count++;
    }
    return count;
}
function sliceCodePoints(str, startCp, maxCp) {
    let cp = 0;
    let i = 0;
    while (i < str.length && cp < startCp) {
        const point = str.codePointAt(i);
        i += point !== undefined && point > 0xffff ? 2 : 1;
        cp++;
    }
    const startIdx = i;
    let taken = 0;
    while (i < str.length && taken < maxCp) {
        const point = str.codePointAt(i);
        i += point !== undefined && point > 0xffff ? 2 : 1;
        taken++;
    }
    return str.slice(startIdx, i);
}
exports.CHAT_MEDIA_PREFIX = 'chat-media/';
exports.DEFAULT_ARCHIVE_MAX_BYTES = 25 * 1024 * 1024;
const DEFAULT_ORPHAN_SWEEP_INTERVAL_MS = 60 * 60 * 1000;
const DEFAULT_ORPHAN_GRACE_MS = 60 * 60 * 1000;
const PURGE_INTERVAL_MS = 15 * 60 * 1000;
const PURGE_BATCH_SIZE = 500;
const PURGE_MAX_BATCHES_PER_RUN = 200;
const SWEEP_CHUNK_SIZE = 500;
const MEDIA_URL_POINTER = /^https?:\/\//i;
const ARCHIVED_MARKER_MAX_METADATA_BYTES = 64 * 1024;
const MAINTENANCE_SHUTDOWN_WAIT_MS = shutdown_budget_1.SHUTDOWN_MAINTENANCE_WAIT_MS;
let ChatMediaArchiveService = class ChatMediaArchiveService {
    repository;
    storageService;
    configService;
    logger = (0, logger_service_1.createLogger)('ChatMediaArchiveService');
    stopMaintenance = [];
    orphanFirstSeenAt = new Map();
    purgeCursor;
    stopping = false;
    inFlightMaintenance = new Set();
    archiveLimiter = new concurrency_limiter_1.ConcurrencyLimiter(ARCHIVE_CONCURRENCY);
    constructor(repository, storageService, configService) {
        this.repository = repository;
        this.storageService = storageService;
        this.configService = configService;
    }
    get enabled() {
        return this.configService.get('chatMedia.archiveEnabled', false);
    }
    get replacesInline() {
        return this.configService.get('chatMedia.inlineMode', 'inline') === 'archive';
    }
    onModuleInit() {
        const failed = (what) => (err) => this.logger.error(`${what} failed`, err instanceof Error ? err.stack : String(err));
        const sweepIntervalMs = this.configService.get('chatMedia.orphanSweepIntervalMs', DEFAULT_ORPHAN_SWEEP_INTERVAL_MS);
        this.stopMaintenance = [
            (0, guarded_interval_1.startGuardedInterval)(() => this.purgeExpired(Date.now()), PURGE_INTERVAL_MS, failed('Chat media purge')),
            (0, guarded_interval_1.startGuardedInterval)(() => this.sweepOrphanedMedia(Date.now()), sweepIntervalMs, failed('Chat media orphan sweep')),
        ];
    }
    async onModuleDestroy() {
        this.stopping = true;
        this.archiveLimiter.close();
        for (const stop of this.stopMaintenance)
            stop();
        this.stopMaintenance = [];
        if (this.inFlightMaintenance.size === 0)
            return;
        let timer;
        try {
            await Promise.race([
                Promise.all([...this.inFlightMaintenance]),
                new Promise(resolve => {
                    timer = setTimeout(resolve, MAINTENANCE_SHUTDOWN_WAIT_MS);
                    timer.unref();
                }),
            ]);
        }
        finally {
            clearTimeout(timer);
        }
    }
    trackMaintenance(promise) {
        const settled = promise.then(() => undefined, () => undefined);
        this.inFlightMaintenance.add(settled);
        void settled.finally(() => this.inFlightMaintenance.delete(settled));
        return promise;
    }
    get dbClosed() {
        return this.repository.manager?.connection?.isInitialized === false;
    }
    get closed() {
        return this.stopping || this.dbClosed;
    }
    async archive(row) {
        if (!this.enabled || this.closed)
            return null;
        if (row.mediaPath)
            return null;
        const media = row.metadata?.media;
        if (!media?.data || media.omitted || !media.mimetype)
            return null;
        if (MEDIA_URL_POINTER.test(media.data))
            return null;
        const maxBytes = this.configService.get('chatMedia.maxBytes', exports.DEFAULT_ARCHIVE_MAX_BYTES);
        const sizeBytes = Buffer.byteLength(media.data, 'base64');
        if (sizeBytes > maxBytes)
            return null;
        const admittedMedia = { ...media, data: media.data, mimetype: media.mimetype };
        return this.trackMaintenance((async () => {
            try {
                return await this.archiveLimiter.run(() => this.archiveAdmitted(row, admittedMedia));
            }
            catch (error) {
                if (error instanceof Error && error.message === 'ConcurrencyLimiter closed')
                    return null;
                throw error;
            }
        })());
    }
    async archiveAdmitted(row, media) {
        if (this.closed)
            return null;
        const key = `${exports.CHAT_MEDIA_PREFIX}${row.sessionId}/${(0, crypto_1.randomUUID)()}.${(0, mime_ext_1.extFromMimetype)(media.mimetype)}`;
        const bytes = Buffer.from(media.data, 'base64');
        const expectedHash = (0, crypto_1.createHash)('sha256').update(bytes).digest();
        try {
            await this.storageService.putFile(key, bytes);
        }
        catch (error) {
            this.logger.error(`Failed to archive chat media for session ${row.sessionId}, message ${row.id}`, error instanceof Error ? error.stack : String(error));
            return null;
        }
        try {
            if (this.replacesInline) {
                await this.verifyStoredReadback(key, bytes.length, expectedHash);
                const isPostgres = this.repository.manager?.connection?.options?.type === 'postgres';
                for (let attempt = 0; attempt < ARCHIVE_CAS_MAX_ATTEMPTS; attempt++) {
                    if (this.closed) {
                        await this.storageService.deleteFile(key).catch(() => undefined);
                        return null;
                    }
                    const current = await this.repository.findOne({
                        where: { id: row.id, mediaPath: (0, typeorm_2.IsNull)(), type: (0, typeorm_2.Not)('revoked') },
                        select: { id: true, metadata: true, waMessageId: true },
                    });
                    const metadata = current?.metadata;
                    const currentMedia = metadata?.media;
                    if (!current?.waMessageId || !currentMedia?.data || currentMedia.data !== media.data) {
                        await this.storageService.deleteFile(key).catch(() => undefined);
                        return null;
                    }
                    const { data: _data, ...rest } = currentMedia;
                    void _data;
                    const qb = this.repository
                        .createQueryBuilder()
                        .update()
                        .set({
                        mediaPath: key,
                        mediaMimetype: media.mimetype,
                        metadata: {
                            ...metadata,
                            media: { ...rest, omitted: true, sizeBytes: bytes.length, archived: true },
                        },
                    })
                        .where({ id: row.id, type: (0, typeorm_2.Not)('revoked'), mediaPath: (0, typeorm_2.IsNull)() });
                    if (isPostgres) {
                        const nonMediaObj = { ...metadata };
                        delete nonMediaObj.media;
                        const mediaMetaObj = { ...currentMedia };
                        delete mediaMetaObj.data;
                        const dataMd5 = (0, crypto_1.createHash)('md5').update(currentMedia.data).digest('hex');
                        qb.andWhere(`("metadata"::jsonb - 'media') = CAST(:nonMedia AS jsonb)`, {
                            nonMedia: JSON.stringify(nonMediaObj),
                        })
                            .andWhere(`(("metadata"::jsonb -> 'media') - 'data') = CAST(:mediaMeta AS jsonb)`, {
                            mediaMeta: JSON.stringify(mediaMetaObj),
                        })
                            .andWhere(`md5("metadata"::jsonb -> 'media' ->> 'data') = :dataMd5`, { dataMd5 });
                    }
                    else {
                        const rawSnapshot = JSON.stringify(metadata);
                        const dataLiteral = JSON.stringify(currentMedia.data);
                        const firstIdx = rawSnapshot.indexOf(dataLiteral);
                        const isUniqueData = firstIdx !== -1 && rawSnapshot.indexOf(dataLiteral, firstIdx + 1) === -1;
                        const prefix = isUniqueData ? rawSnapshot.slice(0, firstIdx) : '';
                        const suffix = isUniqueData ? rawSnapshot.slice(firstIdx + dataLiteral.length) : '';
                        if (rawSnapshot.length <= MAX_SQLITE_INLINE_CAS_CHARS ||
                            !isUniqueData ||
                            prefix.length + suffix.length > MAX_SQLITE_INLINE_CAS_CHARS) {
                            qb.andWhere('"metadata" = :rawSnapshot', { rawSnapshot });
                        }
                        else {
                            const byteLen = Buffer.byteLength(rawSnapshot, 'utf8');
                            const cpLen = countCodePoints(rawSnapshot);
                            const prefixCpLen = countCodePoints(prefix);
                            const dataLiteralCpLen = countCodePoints(dataLiteral);
                            const suffixStartCp = prefixCpLen + dataLiteralCpLen + 1;
                            const sliceLen = Math.min(SQLITE_DATA_SLICE_LEN, dataLiteralCpLen);
                            const midOffset = Math.floor(Math.max(0, dataLiteralCpLen - sliceLen) / 2);
                            const tailOffset = Math.max(0, dataLiteralCpLen - sliceLen);
                            qb.andWhere('OCTET_LENGTH("metadata") = :byteLen AND LENGTH("metadata") = :cpLen ' +
                                'AND SUBSTR("metadata", 1, :prefixCpLen) = :prefix ' +
                                'AND SUBSTR("metadata", :suffixStartCp) = :suffix ' +
                                'AND SUBSTR("metadata", :dataStartCp, :sliceLen) = :dataStartSlice ' +
                                'AND SUBSTR("metadata", :dataMidCp, :sliceLen) = :dataMidSlice ' +
                                'AND SUBSTR("metadata", :dataTailCp, :sliceLen) = :dataTailSlice', {
                                byteLen,
                                cpLen,
                                prefixCpLen,
                                prefix,
                                suffixStartCp,
                                suffix,
                                dataStartCp: prefixCpLen + 1,
                                dataMidCp: prefixCpLen + 1 + midOffset,
                                dataTailCp: prefixCpLen + 1 + tailOffset,
                                sliceLen,
                                dataStartSlice: sliceCodePoints(dataLiteral, 0, sliceLen),
                                dataMidSlice: sliceCodePoints(dataLiteral, midOffset, sliceLen),
                                dataTailSlice: sliceCodePoints(dataLiteral, tailOffset, sliceLen),
                            });
                        }
                    }
                    const result = await qb.execute();
                    if (result.affected !== 0) {
                        return key;
                    }
                }
                await this.storageService.deleteFile(key).catch(() => undefined);
                return null;
            }
            const result = await this.repository.update({ id: row.id, type: (0, typeorm_2.Not)('revoked'), mediaPath: (0, typeorm_2.IsNull)() }, { mediaPath: key, mediaMimetype: media.mimetype });
            if (result.affected === 0) {
                await this.storageService.deleteFile(key).catch(() => undefined);
                return null;
            }
        }
        catch (error) {
            this.logger.warn(`Chat media ${key} written but not published; keeping inline media and leaving the file for the orphan sweep`, {
                error: String(error),
            });
            return null;
        }
        return key;
    }
    async verifyStoredReadback(key, expectedLength, expectedHash) {
        if (typeof this.storageService.openFile === 'function') {
            const source = await this.storageService.openFile(key);
            const hash = (0, crypto_1.createHash)('sha256');
            let actualLength = 0;
            try {
                for await (const chunk of source.stream) {
                    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                    actualLength += buf.length;
                    hash.update(buf);
                }
            }
            finally {
                source.stream.destroy();
            }
            if (actualLength !== expectedLength || !hash.digest().equals(expectedHash)) {
                throw new Error('Archived media did not read back intact');
            }
            return;
        }
        const stored = await this.storageService.getFile(key);
        const actualHash = (0, crypto_1.createHash)('sha256').update(stored).digest();
        if (stored.length !== expectedLength || !actualHash.equals(expectedHash)) {
            throw new Error('Archived media did not read back intact');
        }
    }
    async getMedia(sessionId, chatIds, waMessageId) {
        const row = await this.repository.findOne({ where: { sessionId, chatId: (0, typeorm_2.In)(chatIds), waMessageId } });
        if (!row?.mediaPath || !row.mediaMimetype || row.type === 'revoked')
            return null;
        return { path: row.mediaPath, mimetype: row.mediaMimetype };
    }
    async purgeExpired(now) {
        return this.trackMaintenance(this.runPurgeExpired(now));
    }
    async runPurgeExpired(now) {
        const ttlDays = this.configService.get('chatMedia.ttlDays', 0);
        if (ttlDays <= 0 || this.closed)
            return 0;
        const cutoff = new Date(now - ttlDays * 24 * 60 * 60 * 1000);
        let cleared = 0;
        const isSqlite = ['sqlite', 'better-sqlite3'].includes(this.repository.manager.connection.options.type);
        let after = this.purgeCursor;
        this.purgeCursor = undefined;
        for (let batch = 0; batch < PURGE_MAX_BATCHES_PER_RUN; batch++) {
            if (this.closed)
                break;
            const qb = this.repository
                .createQueryBuilder('m')
                .select(['m.id', 'm.mediaPath'])
                .where('m.mediaPath IS NOT NULL')
                .andWhere('m.createdAt < :cutoff', { cutoff });
            if (after)
                qb.andWhere('m.id > :after', { after });
            const expired = await qb
                .orderBy(isSqlite ? '+m.id' : 'm.id', 'ASC')
                .limit(PURGE_BATCH_SIZE)
                .getMany();
            if (expired.length === 0)
                break;
            after = expired[expired.length - 1].id;
            const clearableIds = [];
            let stoppedMidBatch = false;
            for (const row of expired) {
                if (this.closed) {
                    stoppedMidBatch = true;
                    break;
                }
                try {
                    await this.storageService.deleteFile(row.mediaPath);
                    clearableIds.push(row.id);
                }
                catch (err) {
                    this.logger.warn(`Failed to delete expired chat media ${row.mediaPath}; keeping the row for the next sweep`, {
                        error: String(err),
                    });
                }
            }
            if (clearableIds.length === 0) {
                if (!stoppedMidBatch)
                    this.purgeCursor = after;
                break;
            }
            if (this.dbClosed)
                break;
            const markerKept = await this.dropArchivedMarkers(clearableIds);
            const clearedIds = clearableIds.filter(id => !markerKept.has(id));
            if (clearedIds.length > 0 && !this.dbClosed) {
                await this.repository.update(clearedIds, {
                    mediaPath: null,
                    mediaMimetype: null,
                });
                cleared += clearedIds.length;
            }
            if (stoppedMidBatch || this.closed)
                break;
            if (expired.length < PURGE_BATCH_SIZE)
                break;
            if (batch === PURGE_MAX_BATCHES_PER_RUN - 1)
                this.purgeCursor = after;
        }
        if (cleared > 0)
            this.logger.log(`Chat media retention purge cleared ${cleared} file(s)`);
        return cleared;
    }
    async dropArchivedMarkers(ids) {
        if (this.dbClosed)
            return new Set(ids);
        const marker = '%"archived":true%';
        const candidates = await this.repository
            .createQueryBuilder('m')
            .select('m.id', 'id')
            .addSelect('OCTET_LENGTH(m.metadata)', 'bytes')
            .where('m.id IN (:...ids)', { ids })
            .andWhere('CASE WHEN OCTET_LENGTH(m.metadata) <= :maxBytes THEN m.metadata LIKE :marker ' +
            'ELSE OCTET_LENGTH(m.metadata) IS NOT NULL END', { maxBytes: ARCHIVED_MARKER_MAX_METADATA_BYTES, marker })
            .getRawMany();
        const kept = new Set();
        for (const [index, { id, bytes }] of candidates.entries()) {
            if (this.dbClosed) {
                for (const rest of candidates.slice(index))
                    kept.add(rest.id);
                break;
            }
            const large = Number(bytes) > ARCHIVED_MARKER_MAX_METADATA_BYTES;
            if (large) {
                if (this.stopping) {
                    kept.add(id);
                    continue;
                }
                await (0, promises_1.setImmediate)();
                if (this.dbClosed) {
                    for (const rest of candidates.slice(index))
                        kept.add(rest.id);
                    break;
                }
                if (this.stopping) {
                    kept.add(id);
                    continue;
                }
            }
            try {
                if (large) {
                    const marked = await this.repository
                        .createQueryBuilder('m')
                        .where('m.id = :id', { id })
                        .andWhere('m.metadata LIKE :marker', { marker })
                        .getExists();
                    if (!marked)
                        continue;
                }
                await (0, message_metadata_1.updateMessageMetadata)(this.repository, { id }, metadata => {
                    const media = metadata.media;
                    if (!media || !('archived' in media))
                        return metadata;
                    const { archived: _archived, ...rest } = media;
                    void _archived;
                    return { ...metadata, media: rest };
                });
            }
            catch (error) {
                kept.add(id);
                this.logger.warn(`Failed to drop the archived marker of message ${id}; keeping its row for the next sweep`, {
                    error: String(error),
                });
            }
        }
        return kept;
    }
    async sweepOrphanedMedia(now = Date.now()) {
        return this.trackMaintenance(this.runSweepOrphanedMedia(now));
    }
    async runSweepOrphanedMedia(now) {
        if (this.closed)
            return 0;
        const graceMs = this.configService.get('chatMedia.orphanGraceMs', DEFAULT_ORPHAN_GRACE_MS);
        const removed = await (0, orphan_sweep_1.sweepOrphanedFiles)({
            storage: this.storageService,
            prefix: exports.CHAT_MEDIA_PREFIX,
            graceMs,
            now,
            firstSeenAt: this.orphanFirstSeenAt,
            chunkSize: SWEEP_CHUNK_SIZE,
            referencedAmong: async (keys) => {
                const rows = await this.repository.find({ where: { mediaPath: (0, typeorm_2.In)(keys) }, select: { mediaPath: true } });
                return new Set(rows.map(row => row.mediaPath));
            },
            onDeleteFailed: (file, err) => this.logger.warn(`Failed to delete orphaned chat media ${file}`, { error: String(err) }),
            stopped: () => this.closed,
        });
        if (removed > 0)
            this.logger.log(`Chat media orphan sweep removed ${removed} file(s)`);
        return removed;
    }
};
exports.ChatMediaArchiveService = ChatMediaArchiveService;
exports.ChatMediaArchiveService = ChatMediaArchiveService = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, typeorm_1.InjectRepository)(message_entity_1.Message, 'data')),
    __metadata("design:paramtypes", [typeorm_2.Repository,
        storage_service_1.StorageService,
        config_1.ConfigService])
], ChatMediaArchiveService);
//# sourceMappingURL=chat-media-archive.service.js.map