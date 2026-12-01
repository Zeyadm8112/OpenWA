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
exports.SessionService = exports.AUTOSTART_SHUTDOWN_WAIT_MS = exports.AUTOSTART_THROTTLE_MS = void 0;
exports.linkPreviewDefault = linkPreviewDefault;
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const recovery_queue_1 = require("../../common/utils/recovery-queue");
const recovery_journal_1 = require("../../common/utils/recovery-journal");
const plugin_loader_service_1 = require("../../core/plugins/plugin-loader.service");
const webhook_service_1 = require("../webhook/webhook.service");
const chat_purge_record_1 = require("./chat-purge-record");
const typeorm_1 = require("@nestjs/typeorm");
const typeorm_2 = require("typeorm");
const promises_1 = require("node:timers/promises");
const node_crypto_1 = require("node:crypto");
const engine_transport_error_1 = require("../../common/errors/engine-transport.error");
const session_entity_1 = require("./entities/session.entity");
const session_row_park_1 = require("./session-row-park");
const dto_1 = require("./dto");
const engine_registry_service_1 = require("../../engine/engine-registry.service");
const session_liveness_watchdog_service_1 = require("./session-liveness-watchdog.service");
const session_error_store_service_1 = require("./session-error-store.service");
const session_restriction_store_service_1 = require("./session-restriction-store.service");
const presence_store_service_1 = require("./presence-store.service");
const session_engine_lifecycle_service_1 = require("./session-engine-lifecycle.service");
const session_ownership_service_1 = require("./session-ownership.service");
const session_id_pipe_1 = require("./session-id.pipe");
const paginate_1 = require("../../common/utils/paginate");
const listing_memo_1 = require("../../common/utils/listing-memo");
const db_errors_1 = require("../../common/utils/db-errors");
const database_unavailable_filter_1 = require("../../common/filters/database-unavailable.filter");
const shared_connection_1 = require("../../common/utils/shared-connection");
const feature_flags_1 = require("../../config/feature-flags");
const logger_service_1 = require("../../common/services/logger.service");
const shutdown_service_1 = require("../../common/services/shutdown.service");
const hooks_1 = require("../../core/hooks");
const lid_mapping_store_service_1 = require("../../engine/identity/lid-mapping-store.service");
const jid_candidates_1 = require("../../engine/identity/jid-candidates");
const wa_id_1 = require("../../engine/identity/wa-id");
const message_entity_1 = require("../message/entities/message.entity");
const session_engine_controls_1 = require("./session-engine-controls");
const message_mutation_guard_1 = require("./message-mutation-guard");
const baileys_stored_chat_previews_service_1 = require("../../engine/adapters/baileys-stored-chat-previews.service");
const SESSION_START_RETRY_DELAY_MS = 2_000;
const KEEP_DOWN_PASSES = 5;
let chatPurges = 0;
function restoredDeletions(value) {
    const v = value;
    if (typeof v?.s !== 'string' || !Array.isArray(v.r))
        return undefined;
    return v.r.every(row => typeof row?.id === 'string') ? v : undefined;
}
const LIFECYCLE_DONE = {
    start: 'started',
    stop: 'stopped',
    delete: 'deleted',
    logout: 'logged out',
    'force-kill': 'killed',
};
function linkPreviewDefault(config) {
    const value = config?.linkPreview;
    return typeof value === 'boolean' ? value : null;
}
function isTransientLaunchFailure(error) {
    if (error instanceof engine_transport_error_1.EngineTransportError)
        return true;
    if (error instanceof common_1.HttpException)
        return false;
    return error instanceof Error && (0, db_errors_1.isTransientDbError)(error);
}
exports.AUTOSTART_THROTTLE_MS = 2_000;
exports.AUTOSTART_SHUTDOWN_WAIT_MS = 5_000;
let SessionService = class SessionService {
    sessionRepository;
    messageRepository;
    dataSource;
    engineRegistry;
    watchdog;
    sessionErrors;
    sessionRestrictions;
    presence;
    hookManager;
    engineLifecycle;
    lidMappingStore;
    configService;
    ownership;
    shutdownService;
    webhookService;
    journal;
    pluginLoader;
    logger = (0, logger_service_1.createLogger)('SessionService');
    get engines() {
        return this.engineRegistry;
    }
    autoStartRun = Promise.resolve();
    shuttingDown = false;
    stopRequests = new Map();
    stopRequestSeq = 0;
    startReservations = new Map();
    releaseOwed = new Set();
    chatListings = new listing_memo_1.ListingMemo();
    constructor(sessionRepository, messageRepository, dataSource, engineRegistry, watchdog, sessionErrors, sessionRestrictions, presence, hookManager, engineLifecycle, lidMappingStore, configService, ownership, shutdownService, webhookService, journal, pluginLoader) {
        this.sessionRepository = sessionRepository;
        this.messageRepository = messageRepository;
        this.dataSource = dataSource;
        this.engineRegistry = engineRegistry;
        this.watchdog = watchdog;
        this.sessionErrors = sessionErrors;
        this.sessionRestrictions = sessionRestrictions;
        this.presence = presence;
        this.hookManager = hookManager;
        this.engineLifecycle = engineLifecycle;
        this.lidMappingStore = lidMappingStore;
        this.configService = configService;
        this.ownership = ownership;
        this.shutdownService = shutdownService;
        this.webhookService = webhookService;
        this.journal = journal;
        this.pluginLoader = pluginLoader;
        this.engineRegistry.onRetire(id => this.chatListings.drop(id));
        this.recovery = this.webhookService?.recoveryQueue?.();
        this.recovery?.register('purge', {
            encode: record => (record instanceof chat_purge_record_1.KeptChatPurge ? (0, chat_purge_record_1.journalChatPurge)(record) : undefined),
            decode: (key, value) => {
                const p = (0, chat_purge_record_1.restoredChatPurge)(value);
                return p ? new chat_purge_record_1.KeptChatPurge(key, p.sessionId, p.chatId, p.cutoff, p.since, this.purgeSteps) : undefined;
            },
        });
        this.journal?.snapshot('deletion', () => this.keptDeletions.entries());
    }
    recovery;
    purgeSteps = {
        purge: async (record) => {
            await this.purgeStoredChatOnce(record.sessionId, record.chatId, new Date(record.cutoff));
            return !this.insertsKept(record.sessionId);
        },
        released: (record, reason) => {
            if (!reason)
                return;
            this.logger.error('The removal of a cleared chat the database refused could not be kept any longer', undefined, {
                sessionId: record.sessionId,
                chatId: record.chatId,
                reason,
                action: 'chat_purge_lost',
            });
        },
    };
    get stopping() {
        return this.shuttingDown || this.shutdownService?.isShuttingDown() === true;
    }
    async onModuleInit() {
        await this.engineLifecycle.rows?.landRestored();
        const claimable = this.ownership?.claimableWhere() ?? [{}];
        const result = await this.sessionRepository.update(claimable.map(clause => ({ ...clause, status: (0, typeorm_2.In)(session_entity_1.ACTIVE_STATUSES) })), { status: session_entity_1.SessionStatus.DISCONNECTED });
        if (result.affected && result.affected > 0) {
            this.logger.log(`Reset ${result.affected} session(s) to disconnected on startup`, {
                action: 'startup_reset',
                affected: result.affected,
                nodeId: this.ownership?.nodeId,
            });
        }
    }
    onApplicationBootstrap() {
        this.watchdog.start((id, engine, reason) => this.engineLifecycle.handleEngineDisconnected(id, engine, reason));
        this.ownership?.onLeaseLoss(async (ids) => {
            const { failed } = await this.engineLifecycle.stopOrphanEngines(ids);
            if (failed.length > 0) {
                this.logger.error('Engine teardown failed after lease loss; a peer may run a second engine on the same account until this process restarts', undefined, { sessionIds: failed, action: 'lease_loss_teardown_failed' });
            }
        });
        this.ownership?.setEngineLiveness(id => this.engineLifecycle.isEngineActive(id));
        this.ownership?.startHeartbeat();
        void (this.pluginLoader?.whenRestored() ?? Promise.resolve()).then(() => this.handOverKept());
        if (!(0, feature_flags_1.resolveFeatureFlags)(this.configService).autoStartSessions) {
            void this.noteSessionsLeftDown();
            return;
        }
        this.autoStartRun = this.autoStartSessions().catch((error) => {
            this.logger.error('Auto-start scan failed', error instanceof Error ? error.message : String(error), {
                action: 'auto_start_scan_failed',
            });
        });
    }
    autoStartWhere() {
        const claimable = this.ownership?.claimableWhere() ?? [{}];
        return claimable.map(clause => ({
            ...clause,
            phone: (0, typeorm_2.Not)((0, typeorm_2.IsNull)()),
            status: session_entity_1.SessionStatus.DISCONNECTED,
            desiredState: (0, typeorm_2.IsNull)(),
        }));
    }
    async noteSessionsLeftDown() {
        if (this.stopping)
            return;
        try {
            const count = await this.sessionRepository.count({ where: this.autoStartWhere() });
            if (!count || this.stopping)
                return;
            this.logger.log(`${count} previously authenticated session(s) left disconnected: AUTO_START_SESSIONS is off. ` +
                'Start each with POST /api/sessions/{sessionId}/start, or set AUTO_START_SESSIONS=true on a single-instance deployment', { action: 'auto_start_disabled', count });
        }
        catch (error) {
            if (this.stopping)
                return;
            this.logger.warn('Could not count the sessions auto-start would have started', {
                action: 'auto_start_disabled_scan_failed',
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }
    async autoStartSessions() {
        const sessions = await this.sessionRepository.find({ where: this.autoStartWhere() });
        if (sessions.length === 0)
            return;
        this.logger.log(`Auto-starting ${sessions.length} previously authenticated session(s)`, {
            action: 'auto_start',
            count: sessions.length,
        });
        for (let i = 0; i < sessions.length; i++) {
            if (this.stopping) {
                this.logger.log(`Auto-start stopped at ${i} of ${sessions.length} session(s): shutting down`, {
                    action: 'auto_start_aborted',
                });
                return;
            }
            const max = (0, session_engine_lifecycle_service_1.resolveMaxConcurrentSessions)(this.configService);
            if (max !== null && !this.hasStartCapacity(max)) {
                this.logger.log(`Auto-start stopped at ${i} of ${sessions.length} session(s): MAX_CONCURRENT_SESSIONS reached`, { action: 'auto_start_capacity_reached', max });
                return;
            }
            const session = sessions[i];
            try {
                await this.start(session.id);
                if (this.shuttingDown && !this.isActive(session.id)) {
                    this.logger.log(`Auto-start abandoned for session ${session.name}: shutting down`, {
                        sessionId: session.id,
                        action: 'auto_start_aborted',
                    });
                    return;
                }
                this.logger.log(`Auto-started session: ${session.name}`, {
                    sessionId: session.id,
                    action: 'auto_start_success',
                });
            }
            catch (error) {
                if (error instanceof session_engine_controls_1.SessionStoppedException) {
                    this.logger.log(`Auto-start skipped for session ${session.name}: stopped by an operator`, {
                        sessionId: session.id,
                        action: 'auto_start_skipped',
                    });
                }
                else if (error instanceof session_engine_controls_1.ServerShuttingDownException) {
                    this.logger.log(`Auto-start abandoned for session ${session.name}: shutting down`, {
                        sessionId: session.id,
                        action: 'auto_start_aborted',
                    });
                    return;
                }
                else {
                    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
                    this.logger.error(`Auto-start failed for session: ${session.name}`, errorMessage, {
                        sessionId: session.id,
                        action: 'auto_start_failed',
                    });
                }
            }
            if (i < sessions.length - 1 && !this.stopping) {
                await (0, promises_1.setTimeout)(exports.AUTOSTART_THROTTLE_MS);
            }
        }
    }
    async onModuleDestroy() {
        this.shuttingDown = true;
        this.watchdog.stop();
        this.ownership?.stopHeartbeat();
        this.journal?.noteKept(this.journal.count('deletion'), "cleared chats' deletions not yet handed to plugins");
        await this.engineLifecycle.shutdown();
        let timer;
        const settled = await Promise.race([
            this.autoStartRun.then(() => true),
            new Promise(resolve => (timer = globalThis.setTimeout(resolve, exports.AUTOSTART_SHUTDOWN_WAIT_MS, false))),
        ]);
        clearTimeout(timer);
        if (!settled) {
            this.logger.warn(`Auto-start still launching after ${exports.AUTOSTART_SHUTDOWN_WAIT_MS}ms; shutting down without it`, {
                action: 'auto_start_shutdown_timeout',
            });
        }
        try {
            await this.ownership?.releaseAll([
                ...this.startReservations.keys(),
                ...(this.engineLifecycle.rows?.keptSessions() ?? []),
            ]);
        }
        catch (error) {
            this.logger.warn('Could not release the session claims at shutdown; they lapse with their lease', {
                action: 'session_claim_release_failed',
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }
    async create(dto) {
        const existing = await this.sessionRepository.findOne({
            where: { name: dto.name },
        });
        if (existing) {
            throw new common_1.ConflictException(`Session with name '${dto.name}' already exists`);
        }
        const session = this.sessionRepository.create({
            name: dto.name,
            config: dto.config || {},
            proxyUrl: dto.proxyUrl || null,
            proxyType: dto.proxyType || null,
            status: session_entity_1.SessionStatus.CREATED,
        });
        if (!(await (0, shared_connection_1.awaitNoOpenTransaction)(this.dataSource))) {
            throw new common_1.ServiceUnavailableException(`Session '${dto.name}' was not created: another database transaction stayed open. Retry the create.`);
        }
        let saved;
        try {
            saved = await this.dataSource.transaction(async (manager) => {
                return await manager.save(session);
            });
        }
        catch (err) {
            if ((0, db_errors_1.isUniqueViolation)(err)) {
                throw new common_1.ConflictException(`Session with name '${dto.name}' already exists`);
            }
            throw err;
        }
        this.logger.log(`Session created: ${saved.name}`, {
            sessionId: saved.id,
            action: 'create',
        });
        await this.hookManager.execute('session:created', dto_1.SessionResponseDto.fromEntity(saved, this.isActive(saved.id)), {
            sessionId: saved.id,
            source: 'SessionService',
        });
        return saved;
    }
    async findAll(allowedSessions, opts = {}) {
        const { limit, offset } = (0, paginate_1.resolveListWindow)(opts.limit, opts.offset);
        const options = {
            order: { createdAt: 'DESC', id: 'DESC' },
            take: limit,
            skip: offset,
        };
        const where = {};
        if (allowedSessions && allowedSessions.length > 0) {
            where.id = (0, typeorm_2.In)(allowedSessions);
        }
        if (typeof opts.name === 'string' && opts.name.length > 0) {
            where.name = opts.name;
        }
        if (Object.keys(where).length > 0) {
            options.where = where;
        }
        const sessions = await this.sessionRepository.find(options);
        return sessions.map(session => this.attachRuntimeState(session));
    }
    async findOne(id) {
        const session = await this.sessionRepository.findOne({ where: { id } });
        if (!session) {
            throw (0, session_id_pipe_1.sessionNotFound)(id);
        }
        return this.attachRuntimeState(session);
    }
    attachRuntimeState(session) {
        return this.sessionRestrictions.attachTo(this.sessionErrors.attachTo(session));
    }
    projectConfig(config) {
        const { maxAttempts, baseDelay } = (0, session_engine_lifecycle_service_1.resolveReconnectConfig)(config);
        return {
            autoRejectCalls: config?.autoRejectCalls === true,
            maxReconnectAttempts: Number.isFinite(maxAttempts) ? maxAttempts : null,
            reconnectBaseDelay: baseDelay,
            linkPreview: linkPreviewDefault(config),
        };
    }
    async getConfig(id) {
        const session = await this.findOne(id);
        return this.projectConfig(session.config ?? {});
    }
    async updateConfig(id, dto) {
        for (let attempt = 1;; attempt++) {
            const row = await this.sessionRepository
                .createQueryBuilder('session')
                .select('session.config', 'config')
                .where('session.id = :id', { id })
                .getRawOne();
            if (!row) {
                throw (0, session_id_pipe_1.sessionNotFound)(id);
            }
            const stored = row.config;
            const parsed = stored ? JSON.parse(stored) : null;
            const config = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? { ...parsed } : {};
            for (const key of ['autoRejectCalls', 'maxReconnectAttempts', 'reconnectBaseDelay', 'linkPreview']) {
                const value = dto[key];
                if (value === undefined)
                    continue;
                if (value === null) {
                    delete config[key];
                }
                else {
                    config[key] = value;
                }
            }
            const { affected } = await this.sessionRepository.update({ id, config: (0, typeorm_2.Raw)(column => (stored === null ? `${column} IS NULL` : `${column} = :stored`), { stored }) }, { config: config });
            if (affected !== 0) {
                return this.projectConfig(config);
            }
            if (attempt >= 5) {
                throw new common_1.ConflictException('Session config is being changed by other requests; retry');
            }
        }
    }
    async getProxy(id) {
        const session = await this.findOne(id);
        return (0, dto_1.projectSessionProxy)(session);
    }
    async updateProxy(id, dto) {
        const session = await this.findOne(id);
        if (dto.proxyUrl === null) {
            await this.sessionRepository.update(id, { proxyUrl: null, proxyType: null });
            return (0, dto_1.projectSessionProxy)({ proxyUrl: null });
        }
        if (dto.proxyUrl !== undefined) {
            await this.sessionRepository.update(id, { proxyUrl: dto.proxyUrl, proxyType: null });
            return (0, dto_1.projectSessionProxy)({ proxyUrl: dto.proxyUrl });
        }
        return (0, dto_1.projectSessionProxy)(session);
    }
    findOneForDelete(id) {
        return this.checkedBefore('delete', id, () => this.findOne(id));
    }
    async delete(id) {
        const request = this.markStopping(id, 'delete');
        const stops = this.stopRequests.get(id);
        const endDelete = this.engineLifecycle.holdDelete(id);
        let claimed = false;
        let ownsClaim;
        try {
            try {
                if (this.ownership) {
                    await this.assertNotHeldElsewhere(id, request);
                    await this.claimForDelete(id, this.ownership, request, captured => {
                        claimed = true;
                        ownsClaim = captured;
                    });
                    claimed = true;
                    ownsClaim ??= this.ownership.captureClaim?.(id);
                }
                await this.keepDownForDelete(id, stops, ownsClaim).catch((error) => {
                    this.dropStopMark(id, request);
                    this.withdrawStop(request);
                    throw this.unavailableIfRecordFailed(error, 'delete', id);
                });
                let readFailed = false;
                await this.engineLifecycle
                    .delete(id, {
                    mark: request.mark,
                    ownsClaim,
                    onReadFailed: () => {
                        readFailed = true;
                    },
                    onRemoving: () => {
                        this.takeStop(request);
                        stops.removing = true;
                    },
                })
                    .catch((error) => {
                    if (request.state !== 'taken')
                        this.withdrawStop(request);
                    throw readFailed ? this.unavailableIfDatabaseDown(error, 'delete', id) : (0, database_unavailable_filter_1.markAfterEffect)(error);
                });
            }
            finally {
                endDelete();
            }
            await this.releaseAfterTeardown(id, ownsClaim);
        }
        catch (error) {
            await this.leaveDelete(id, request, ownsClaim);
            if (claimed)
                await this.releaseAfterTeardown(id, ownsClaim);
            this.discardStopMarkForMissingSession(id, request, error);
            this.engineLifecycle.settleStopping(id, request.mark);
            throw error;
        }
        await this.leaveDelete(id, request, ownsClaim);
        this.engineLifecycle.settleStopping(id, request.mark);
    }
    async leaveDelete(id, request, ownsClaim) {
        const stops = this.stopRequests.get(id);
        request.ended = true;
        const deleting = () => [...stops.requests].some(other => other.kind === 'delete' && !other.ended);
        if (!deleting() && !stops.givingBack && (ownsClaim?.() ?? true)) {
            const clear = stops.recorded && !stops.removing;
            stops.recorded = false;
            stops.givingBack = this.clearDeleteStop(id, clear).then(cleared => {
                if (!cleared)
                    stops.recorded = true;
                stops.givingBack = undefined;
            });
            await stops.givingBack;
        }
        if (!deleting() && !stops.givingBack) {
            stops.recorded = false;
            stops.removing = false;
        }
        this.endStop(id, request);
    }
    async claimUnlessHeldElsewhere(id, ownership, onClaimed) {
        const claim = () => (onClaimed ? ownership.claim(id, onClaimed) : ownership.claim(id));
        if (await claim())
            return true;
        if (await ownership.isHeldByOtherNode(id)) {
            this.logger.warn('Session is held by another node', { sessionId: id, nodeId: ownership.nodeId });
            return false;
        }
        return claim();
    }
    async claimForDelete(id, ownership, request, onClaimed) {
        let claimed;
        try {
            claimed = await this.claimUnlessHeldElsewhere(id, ownership, onClaimed);
        }
        catch (error) {
            this.dropStopMark(id, request);
            this.withdrawStop(request);
            this.logger.warn(`Could not claim session ${id} for the delete; nothing was deleted`, {
                sessionId: id,
                action: 'session_delete_claim_failed',
                error: error instanceof Error ? error.message : String(error),
            });
            throw new common_1.ServiceUnavailableException(`Session ${id} could not be claimed for the delete; nothing was deleted`);
        }
        if (claimed)
            return;
        this.withdrawStop(request);
        try {
            await this.checkedBefore('delete', id, () => this.findOne(id));
        }
        catch (error) {
            this.dropStopMark(id, request);
            throw error;
        }
        throw new common_1.ConflictException(`Session ${id} is running on another node`);
    }
    async keepDownForDelete(id, stops, ownsClaim) {
        if (stops.givingBack)
            await stops.givingBack;
        const record = async (sessions) => {
            const { affected } = await sessions.update({ id, desiredState: (0, typeorm_2.IsNull)() }, { desiredState: 'deleting' });
            if (affected === 1 || this.engineLifecycle.rows?.takeClear(id) === true)
                stops.recorded = true;
            await sessions.update({ id, desiredState: 'stopped' }, { desiredState: 'deleting-stopped' });
        };
        if (!this.ownership)
            return record(this.sessionRepository);
        if (!(await (0, shared_connection_1.awaitNoOpenTransaction)(this.dataSource))) {
            throw new common_1.ServiceUnavailableException(`Session ${id} could not record its delete: another transaction stayed open`);
        }
        await this.dataSource.transaction(async (manager) => {
            const { affected } = await manager
                .createQueryBuilder()
                .update(session_entity_1.Session)
                .set({ nodeId: this.ownership.nodeId, updatedAt: () => '"updatedAt"' })
                .where({ id, nodeId: this.ownership.nodeId })
                .execute();
            if (affected !== 1 || ownsClaim?.() === false) {
                return this.checkedBefore('delete', id, () => (0, session_engine_controls_1.refuseLostDeleteClaim)(manager, id, `Session ${id} is no longer owned by this delete`));
            }
            await record(manager.getRepository(session_entity_1.Session));
        });
    }
    async clearDeleteStop(id, clear) {
        try {
            const owners = this.ownership
                ? [{ nodeId: this.ownership.nodeId }, { nodeId: (0, typeorm_2.IsNull)() }]
                : [{}];
            if (clear) {
                await this.sessionRepository.update(owners.map(owner => ({ id, ...owner, desiredState: 'deleting' })), { desiredState: null });
            }
            await this.sessionRepository.update(owners.map(owner => ({ id, ...owner, desiredState: 'deleting-stopped' })), { desiredState: 'stopped' });
            return true;
        }
        catch (error) {
            const moves = [['deleting-stopped', 'stopped']];
            if (clear)
                moves.unshift(['deleting', null]);
            const rows = this.engineLifecycle.rows;
            rows?.keep(id, { field: 'desiredState', moves, owners: rows.owners() }, error);
            this.logger.warn(`Could not clear the stop a failed delete recorded for session ${id}`, {
                sessionId: id,
                action: 'session_delete_stop_clear_failed',
                error: error instanceof Error ? error.message : String(error),
            });
            return false;
        }
    }
    discardStopMarkForMissingSession(id, request, error) {
        if (!(error instanceof common_1.NotFoundException))
            return;
        this.dropStopMark(id, request);
        this.engineLifecycle.clearFinishedStops(id);
    }
    unavailableIfDatabaseDown(error, verb, id) {
        if (error instanceof common_1.HttpException || !(0, db_errors_1.isTransientDbError)(error))
            return error;
        const done = LIFECYCLE_DONE[verb];
        this.logger.warn(`Could not check session ${id} for the ${verb}; nothing was ${done}`, {
            sessionId: id,
            action: `session_${verb.replace('-', '_')}_check_failed`,
            error: error instanceof Error ? error.message : String(error),
        });
        return new common_1.ServiceUnavailableException(`Session ${id} could not be checked for the ${verb}; nothing was ${done}`);
    }
    unavailableIfRecordFailed(error, verb, id) {
        if (error instanceof common_1.HttpException || !(0, db_errors_1.isTransientDbError)(error))
            return error;
        const done = LIFECYCLE_DONE[verb];
        this.logger.warn(`Could not record the ${verb} of session ${id}; nothing was ${done}`, {
            sessionId: id,
            action: `session_${verb}_record_failed`,
            error: error instanceof Error ? error.message : String(error),
        });
        return new common_1.ServiceUnavailableException(`Session ${id} could not record the ${verb}; nothing was ${done}. The ${verb} may have been recorded, so repeating the request is safe`);
    }
    async checkedBefore(verb, id, read) {
        try {
            return await read();
        }
        catch (error) {
            throw this.unavailableIfDatabaseDown(error, verb, id);
        }
    }
    async assertNotHeldElsewhere(id, request) {
        const heldElsewhere = await this.ownership?.isHeldByOtherNode(id).catch((error) => {
            this.dropStopMark(id, request);
            this.withdrawStop(request);
            throw this.unavailableIfDatabaseDown(error, request.kind, id);
        });
        if (heldElsewhere) {
            this.withdrawStop(request);
            throw new common_1.ConflictException(`Session ${id} is running on another node`);
        }
    }
    async start(id, { explicit = false } = {}) {
        this.refuseIfShuttingDown();
        const max = (0, session_engine_lifecycle_service_1.resolveMaxConcurrentSessions)(this.configService);
        if (this.ownership && max !== null) {
            const holders = this.startSlotsInUse();
            holders.delete(id);
            if (holders.size >= max) {
                const ownership = this.ownership;
                await this.checkedBefore('start', id, async () => {
                    await this.findOne(id);
                    if (await ownership.isHeldByOtherNode(id)) {
                        throw new common_1.ConflictException(`Session ${id} is running on another node`);
                    }
                });
                throw new common_1.BadRequestException(`Maximum concurrent sessions reached (${max})`);
            }
        }
        this.startReservations.set(id, (this.startReservations.get(id) ?? 0) + 1);
        try {
            return await this.claimAndStart(id, explicit);
        }
        finally {
            const left = (this.startReservations.get(id) ?? 1) - 1;
            if (left > 0) {
                this.startReservations.set(id, left);
            }
            else {
                this.startReservations.delete(id);
                this.dropEndedStops(id);
                if (this.releaseOwed.delete(id))
                    await this.releaseUnlessEngineActive(id, undefined, { correctStatus: true });
            }
        }
    }
    refuseIfShuttingDown() {
        if (this.stopping)
            throw new session_engine_controls_1.ServerShuttingDownException();
    }
    async claimAndStart(id, explicit) {
        const stopRequestsBefore = this.stopRequestSeq;
        if (this.ownership)
            await this.claimForStart(id, this.ownership);
        let session;
        try {
            session = await this.startWithTransientRetry(id, explicit, stopRequestsBefore);
        }
        catch (error) {
            await this.keepDownIfStoppedDuringStart(id, explicit, stopRequestsBefore);
            await this.releaseUnlessEngineActive(id, undefined, { correctStatus: true });
            throw error;
        }
        await this.keepDownIfStoppedDuringStart(id, explicit, stopRequestsBefore);
        await this.releaseUnlessEngineActive(id, undefined, { correctStatus: true });
        return session;
    }
    async claimForStart(id, ownership) {
        let claimed;
        try {
            claimed = await this.claimUnlessHeldElsewhere(id, ownership);
        }
        catch (error) {
            this.logger.warn(`Could not claim session ${id} for the start; nothing was started`, {
                sessionId: id,
                action: 'session_start_claim_failed',
                error: error instanceof Error ? error.message : String(error),
            });
            throw new common_1.ServiceUnavailableException(`Session ${id} could not be claimed for the start; nothing was started`);
        }
        if (claimed)
            return;
        await this.checkedBefore('start', id, () => this.findOne(id));
        throw new common_1.ConflictException(`Session ${id} is running on another node`);
    }
    async startWithTransientRetry(id, explicit, stopRequestsBefore) {
        if (this.stoppedSince(id, stopRequestsBefore)) {
            throw new session_engine_controls_1.SessionStoppedException(`Session ${id} was stopped`);
        }
        this.refuseIfShuttingDown();
        const stoppedSince = () => this.stoppedSince(id, stopRequestsBefore);
        try {
            return await this.engineLifecycle.start(id, { explicit, stoppedSince });
        }
        catch (error) {
            if (!isTransientLaunchFailure(error))
                throw error;
            this.logger.warn(`Transient launch failure for session ${id}; retrying once`, {
                sessionId: id,
                action: 'session_start_transient_retry',
                error: error instanceof Error ? error.message : String(error),
            });
            await (0, promises_1.setTimeout)(SESSION_START_RETRY_DELAY_MS);
            if (this.stoppedSince(id, stopRequestsBefore)) {
                throw new session_engine_controls_1.SessionStoppedException(`Session ${id} was stopped`);
            }
            try {
                this.refuseIfShuttingDown();
                if (this.ownership)
                    await this.claimForStart(id, this.ownership);
                if (this.stoppedSince(id, stopRequestsBefore)) {
                    throw new session_engine_controls_1.SessionStoppedException(`Session ${id} was stopped`);
                }
                this.refuseIfShuttingDown();
                return await this.engineLifecycle.start(id, { explicit, stoppedSince });
            }
            catch (retryError) {
                if (retryError instanceof session_engine_controls_1.ServerShuttingDownException) {
                    const claimable = this.ownership?.claimableWhere() ?? [{}];
                    const rows = this.engineLifecycle.rows;
                    const handBack = {
                        field: 'status',
                        moves: [[session_entity_1.SessionStatus.FAILED, session_entity_1.SessionStatus.DISCONNECTED]],
                        owners: rows?.owners(),
                    };
                    const live = rows?.begin(id, 'status');
                    if (live?.wait)
                        await live.wait;
                    const superseded = rows?.kept(id, 'status');
                    try {
                        const { affected } = await this.sessionRepository.update(claimable.map(clause => ({ ...clause, id, status: session_entity_1.SessionStatus.FAILED })), { status: session_entity_1.SessionStatus.DISCONNECTED });
                        live?.end();
                        if (affected)
                            rows?.landed(id, 'status', session_entity_1.SessionStatus.DISCONNECTED, superseded);
                        else
                            rows?.follow(id, handBack);
                    }
                    catch (error) {
                        rows?.keep(id, handBack, error);
                    }
                    finally {
                        live?.end();
                    }
                }
                throw retryError;
            }
        }
    }
    async stop(id) {
        const request = this.markStopping(id, 'stop');
        let session;
        let readFailed = false;
        try {
            if (this.ownership)
                await this.assertNotHeldElsewhere(id, request);
            session = await this.engineLifecycle.stop(id, {
                mark: request.mark,
                afterRead: () => {
                    this.takeStop(request);
                    return this.keepDown(id, read => this.checkedBefore('stop', id, read)).catch((error) => {
                        this.dropStopMark(id, request);
                        this.withdrawStop(request);
                        throw this.unavailableIfRecordFailed(error, 'stop', id);
                    });
                },
                onReadFailed: () => {
                    readFailed = true;
                    this.withdrawStop(request);
                },
            });
        }
        catch (error) {
            if (error instanceof common_1.BadGatewayException)
                await this.releaseAfterTeardown(id);
            this.discardStopMarkForMissingSession(id, request, error);
            throw readFailed ? this.unavailableIfDatabaseDown(error, 'stop', id) : (0, database_unavailable_filter_1.markAfterEffect)(error);
        }
        finally {
            this.endStop(id, request);
            this.engineLifecycle.settleStopping(id, request.mark);
        }
        await this.releaseAfterTeardown(id);
        return session;
    }
    async logout(id) {
        let request;
        const issue = () => (request ??= this.requestStop(id, 'stop'));
        const withdraw = () => {
            if (request)
                this.withdrawStop(request);
        };
        if (this.engines.get(id))
            issue();
        let readFailed = false;
        try {
            const session = await this.engineLifecycle.logout(id, {
                onReadFailed: () => {
                    readFailed = true;
                    withdraw();
                },
                onEngineFound: () => {
                    issue();
                },
            });
            await this.releaseAfterTeardown(id);
            return session;
        }
        catch (error) {
            if (error instanceof common_1.BadRequestException)
                withdraw();
            if (request && !(error instanceof common_1.BadRequestException))
                await this.releaseAfterTeardown(id);
            throw readFailed ? this.unavailableIfDatabaseDown(error, 'logout', id) : (0, database_unavailable_filter_1.markAfterEffect)(error);
        }
        finally {
            if (request)
                this.endStop(id, request);
        }
    }
    async forceKill(id) {
        let request;
        const issue = () => (request ??= this.requestStop(id, 'stop'));
        const withdraw = () => {
            if (request)
                this.withdrawStop(request);
        };
        if (this.engines.get(id))
            issue();
        let readFailed = false;
        try {
            const session = await this.engineLifecycle.forceKill(id, {
                onReadFailed: () => {
                    readFailed = true;
                    withdraw();
                },
                onEngineFound: () => this.takeStop(issue()),
                recordStop: () => this.keepDown(id),
            });
            await this.releaseAfterTeardown(id);
            return session;
        }
        catch (error) {
            if (error instanceof common_1.BadRequestException)
                withdraw();
            if (request && !(error instanceof common_1.BadRequestException))
                await this.releaseAfterTeardown(id);
            throw readFailed ? this.unavailableIfDatabaseDown(error, 'force-kill', id) : (0, database_unavailable_filter_1.markAfterEffect)(error);
        }
        finally {
            if (request)
                this.endStop(id, request);
        }
    }
    async keepDown(id, check = read => read(), passes = KEEP_DOWN_PASSES) {
        const claims = this.ownership
            ? [
                { id, nodeId: (0, typeorm_2.IsNull)() },
                { id, nodeId: this.ownership.nodeId },
            ]
            : [{ id }];
        const where = this.ownership
            ? claims.flatMap(claim => [
                { ...claim, desiredState: (0, typeorm_2.IsNull)() },
                { ...claim, desiredState: 'stopped' },
            ])
            : id;
        const { affected } = await this.sessionRepository.update(where, { desiredState: 'stopped' });
        if (affected === 0) {
            const deleting = await this.sessionRepository.update({ id, desiredState: (0, typeorm_2.In)(['deleting', 'deleting-stopped']) }, { desiredState: 'deleting-stopped' });
            if (deleting.affected === 1)
                return;
            if ((await this.sessionRepository.update(where, { desiredState: 'stopped' })).affected === 1)
                return;
            if (this.ownership && (await this.ownership.stopExpiredForeignClaim(id)))
                return;
            const heldElsewhere = await check(async () => {
                await this.findOne(id);
                return !this.ownership || (await this.ownership.isHeldByOtherNode(id));
            });
            if (heldElsewhere) {
                throw new common_1.ConflictException(`Session ${id} is running on another node`);
            }
            if (passes > 1)
                return this.keepDown(id, check, passes - 1);
            this.logger.warn(`Could not record the stop of session ${id}: no write took the row in ${KEEP_DOWN_PASSES} passes`, {
                sessionId: id,
                action: 'session_stop_record_unsettled',
            });
        }
    }
    async keepDownIfStoppedDuringStart(id, explicit, stopRequestsBefore) {
        const stoppedMeanwhile = this.stoppedSince(id, stopRequestsBefore, { taken: true });
        if (!explicit || !stoppedMeanwhile || this.engineLifecycle.isEngineActive(id))
            return;
        await this.keepDown(id).catch((error) => {
            const rows = this.engineLifecycle.rows;
            rows?.keep(id, { field: 'desiredState', moves: session_row_park_1.STOP_MOVES, owners: rows.owners() }, error);
            this.logger.error('Failed to record a stop that landed during a start', error instanceof Error ? error.message : String(error), { sessionId: id, action: 'start_keep_down_failed' });
        });
    }
    markStopping(id, kind) {
        const request = this.requestStop(id, kind);
        request.mark = this.engineLifecycle.markStopping(id);
        return request;
    }
    dropStopMark(id, request) {
        this.engineLifecycle.clearStopping(id, request.mark);
    }
    requestStop(id, kind) {
        let stops = this.stopRequests.get(id);
        if (!stops) {
            stops = { requests: new Set(), recorded: false, removing: false };
            this.stopRequests.set(id, stops);
        }
        const request = { kind, seq: ++this.stopRequestSeq, state: 'pending', ended: false };
        stops.requests.add(request);
        return request;
    }
    takeStop(request) {
        if (request.state === 'pending')
            request.state = 'taken';
    }
    withdrawStop(request) {
        request.state = 'withdrawn';
    }
    endStop(id, request) {
        request.ended = true;
        const stops = this.stopRequests.get(id);
        if (!stops)
            return;
        if (request.state === 'withdrawn' || !this.startReservations.has(id))
            stops.requests.delete(request);
        this.tidyStops(id, stops);
    }
    dropEndedStops(id) {
        const stops = this.stopRequests.get(id);
        if (!stops)
            return;
        for (const request of stops.requests)
            if (request.ended)
                stops.requests.delete(request);
        this.tidyStops(id, stops);
    }
    tidyStops(id, stops) {
        if (stops.requests.size === 0 && !stops.givingBack)
            this.stopRequests.delete(id);
    }
    stoppedSince(id, since, { taken = false } = {}) {
        for (const request of this.stopRequests.get(id)?.requests ?? []) {
            if (request.seq > since && request.state !== 'withdrawn' && (!taken || request.state === 'taken'))
                return true;
        }
        return false;
    }
    async releaseAfterTeardown(id, ownsClaim) {
        if (this.startReservations.has(id))
            return;
        await this.releaseUnlessEngineActive(id, ownsClaim
            ? () => ownsClaim() && !this.startReservations.has(id) && !this.engineLifecycle.isEngineActive(id)
            : undefined);
    }
    async releaseUnlessEngineActive(id, ownsClaim, { correctStatus = false } = {}) {
        if (!this.ownership || this.engineLifecycle.isEngineActive(id)) {
            return;
        }
        if ((this.startReservations.get(id) ?? 0) > 1) {
            this.releaseOwed.add(id);
            return;
        }
        this.releaseOwed.delete(id);
        await this.releaseClaimBestEffort(id, ownsClaim);
        if (correctStatus)
            await this.disconnectReleasedRow(id);
    }
    async disconnectReleasedRow(id) {
        const rows = this.engineLifecycle.rows;
        const live = rows?.begin(id, 'status');
        if (live?.wait)
            await live.wait;
        const superseded = rows?.kept(id, 'status');
        try {
            const { affected } = await this.sessionRepository.update({ id, nodeId: (0, typeorm_2.IsNull)(), status: (0, typeorm_2.In)(session_entity_1.ACTIVE_STATUSES) }, { status: session_entity_1.SessionStatus.DISCONNECTED });
            live?.end();
            if (affected) {
                rows?.landed(id, 'status', session_entity_1.SessionStatus.DISCONNECTED, superseded);
                this.engineLifecycle.announceStatus(id, session_entity_1.SessionStatus.DISCONNECTED);
            }
        }
        catch (error) {
            const moves = session_entity_1.ACTIVE_STATUSES.map((status) => [status, session_entity_1.SessionStatus.DISCONNECTED]);
            rows?.keep(id, { field: 'status', moves, owners: [null] }, error);
            this.logger.warn(`Could not mark session ${id} disconnected after its start left no engine`, {
                sessionId: id,
                action: 'session_release_status_failed',
                error: error instanceof Error ? error.message : String(error),
            });
        }
        finally {
            live?.end();
        }
    }
    async releaseClaimBestEffort(id, ownsClaim) {
        if (!this.ownership)
            return;
        const rows = this.engineLifecycle.rows;
        if (rows && !(await rows.landKept(id))) {
            this.logger.warn(`Keeping the claim of session ${id}: a write of its row is kept until the database answers`, {
                sessionId: id,
                action: 'session_claim_release_failed',
                error: 'a kept row write could not be written yet',
            });
            return;
        }
        try {
            if (ownsClaim)
                await this.ownership.release(id, ownsClaim);
            else
                await this.ownership.release(id);
        }
        catch (error) {
            this.logger.warn(`Could not hand back the claim of session ${id}; it lapses with its lease`, {
                sessionId: id,
                action: 'session_claim_release_failed',
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }
    async getQRCode(id) {
        const session = await this.findOne(id);
        const engine = this.engines.require(id, () => new common_1.BadRequestException('Session is not started. Call POST /sessions/:sessionId/start first.'));
        const qrCode = engine.getQRCode();
        if (!qrCode) {
            if (session.status === session_entity_1.SessionStatus.READY) {
                throw new common_1.BadRequestException('Session is already authenticated, no QR code needed');
            }
            throw new common_1.BadRequestException('QR code is not ready yet. Please wait...');
        }
        return {
            qrCode,
            status: session.status,
        };
    }
    claimQrAudit(id, qrCode, reader) {
        return this.engineLifecycle.claimQrAudit(id, qrCode, reader);
    }
    releaseQrAudit(id, qrCode, reader) {
        this.engineLifecycle.releaseQrAudit(id, qrCode, reader);
    }
    async requestPairingCode(id, phoneNumber) {
        const session = await this.findOne(id);
        const engine = this.engines.require(id, () => new common_1.BadRequestException('Session is not started. Call POST /sessions/:sessionId/start first.'));
        if (session.status === session_entity_1.SessionStatus.READY) {
            throw new common_1.BadRequestException('Session is already authenticated, no pairing needed');
        }
        if (this.pairingMayRevoke() && (await this.otherSessionHoldsNumber(id, phoneNumber))) {
            throw new common_1.ConflictException('That number is linked to another session. Delete that session, or log it out while it runs, before pairing this one.');
        }
        const pairingCode = await engine.requestPairingCode(phoneNumber);
        return { pairingCode, status: session.status };
    }
    pairingMayRevoke() {
        return (this.configService?.get('engine.type') ?? 'whatsapp-web.js') === 'whatsapp-web.js';
    }
    async otherSessionHoldsNumber(id, phoneNumber) {
        const key = (0, message_mutation_guard_1.phoneKey)(phoneNumber);
        const others = await this.sessionRepository.find({
            where: { id: (0, typeorm_2.Not)(id), phone: (0, typeorm_2.Not)((0, typeorm_2.IsNull)()) },
            select: { phone: true },
        });
        return others.some(other => other.phone !== null && (0, message_mutation_guard_1.phoneKey)(other.phone) === key);
    }
    getEngine(id) {
        return this.engines.get(id);
    }
    requireEngine(id) {
        return this.engines.require(id);
    }
    async listGroups(id, offset) {
        await this.findOne(id);
        const engine = this.requireEngine(id);
        const groups = await this.engines.groupListings.read(id, offset, () => engine.getGroups());
        return groups.map(g => ({
            id: g.id,
            name: g.name,
            linkedParentJID: g.linkedParentJID,
        }));
    }
    async listChats(id, offset) {
        await this.findOne(id);
        const engine = this.requireEngine(id);
        return this.chatListings.read(id, offset, async () => [...(await engine.getChats())].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)));
    }
    async getChats(id, opts = {}) {
        return (0, paginate_1.paginate)(await this.listChats(id, opts.offset), opts.limit, opts.offset);
    }
    async subscribeToPresence(id, chatId) {
        await this.findOne(id);
        const engine = this.requireEngine(id);
        return engine.subscribeToPresence(chatId);
    }
    async setOnlinePresence(id, available) {
        await this.findOne(id);
        const engine = this.requireEngine(id);
        await engine.setOnlinePresence(available);
        if (this.engines.isLive(id, engine))
            this.presence.setOwnIntent(id, available);
    }
    async getPresence(id, chatId) {
        await this.findOne(id);
        const candidates = await (0, jid_candidates_1.resolveJidCandidates)(chatId, {
            resolveLid: lid => this.lidMappingStore.findPhoneForLid(lid),
            lidsForPhone: phone => this.lidMappingStore.findLidsForPhone(phone),
        });
        if (!this.engines.has(id))
            return null;
        let latest = null;
        for (const candidate of candidates) {
            const reported = this.presence.get(id, candidate);
            if (reported && (!latest || reported.observedAt > latest.observedAt))
                latest = reported;
        }
        return latest;
    }
    async sendSeen(id, chatId, messageIds) {
        await this.findOne(id);
        const engine = this.requireEngine(id);
        const authors = await this.groupAuthors(id, chatId, messageIds);
        return engine
            .sendSeen(chatId, messageIds, authors, this.storedLastMessage(id, chatId, engine, { receivedOnly: true }))
            .finally(() => this.chatListings.drop(id));
    }
    async groupAuthors(sessionId, chatId, messageIds) {
        if (!messageIds?.length || (0, wa_id_1.chatKind)(chatId) !== 'group')
            return undefined;
        try {
            const rows = await this.messageRepository.find({
                where: { sessionId, chatId, waMessageId: (0, typeorm_2.In)(messageIds), direction: message_entity_1.MessageDirection.INCOMING },
                select: { waMessageId: true, author: true },
            });
            return new Map(rows.flatMap(row => (row.waMessageId && row.author ? [[row.waMessageId, row.author]] : [])));
        }
        catch (error) {
            this.logger.warn('Could not read who posted the messages a read names; sending the read without them', {
                sessionId,
                error: error instanceof Error ? error.message : String(error),
            });
            return undefined;
        }
    }
    async markUnread(id, chatId) {
        await this.findOne(id);
        const engine = this.requireEngine(id);
        return engine
            .markUnread(chatId, this.storedLastMessage(id, chatId, engine))
            .finally(() => this.chatListings.drop(id));
    }
    storedLastMessage(sessionId, chatId, engine, { receivedOnly = false } = {}) {
        return async () => {
            const linkedPhone = engine.getPhoneNumber();
            if (!linkedPhone)
                return null;
            const own = (0, typeorm_2.In)((0, baileys_stored_chat_previews_service_1.ownAccountIds)(linkedPhone));
            const expanded = await (0, jid_candidates_1.resolveJidCandidates)(chatId, {
                resolveLid: lid => this.lidMappingStore.findPhoneForLid(lid),
                lidsForPhone: phone => this.lidMappingStore.findLidsForPhone(phone),
            });
            const base = {
                sessionId,
                chatId: (0, typeorm_2.In)([...new Set([chatId, ...expanded])]),
                waMessageId: (0, typeorm_2.Not)((0, typeorm_2.IsNull)()),
                timestamp: (0, typeorm_2.Not)((0, typeorm_2.IsNull)()),
            };
            const received = { ...base, direction: message_entity_1.MessageDirection.INCOMING, to: own };
            const sent = { ...base, direction: message_entity_1.MessageDirection.OUTGOING, from: own };
            const where = (0, wa_id_1.parseWaId)(chatId).kind === 'group'
                ? [{ ...received, author: (0, typeorm_2.Not)((0, typeorm_2.IsNull)()) }, ...(receivedOnly ? [] : [sent])]
                : receivedOnly
                    ? [received]
                    : [received, sent];
            const row = await this.messageRepository.findOne({
                where,
                order: { timestamp: 'DESC', createdAt: 'DESC' },
                select: { id: true, waMessageId: true, chatId: true, direction: true, author: true, timestamp: true },
            });
            if (!row)
                return null;
            const filed = (0, wa_id_1.parseWaId)(row.chatId);
            const lids = expanded.filter(candidate => (0, wa_id_1.parseWaId)(candidate).kind === 'lid');
            if (filed.kind !== 'lid' && lids.length > 1)
                return null;
            const lid = filed.kind === 'lid' ? `${filed.userPart}@lid` : lids[0];
            const sender = (0, wa_id_1.parseWaId)(chatId).kind === 'group' && row.direction === message_entity_1.MessageDirection.INCOMING ? row.author : undefined;
            const authorLids = sender ? await this.persistedLidsOf(sender) : [];
            if (authorLids.length > 1)
                return null;
            const authorLid = authorLids[0];
            return {
                id: row.waMessageId,
                fromMe: row.direction === message_entity_1.MessageDirection.OUTGOING,
                ...(row.author ? { author: row.author } : {}),
                timestamp: row.timestamp,
                ...(lid ? { lid } : {}),
                ...(authorLid ? { authorLid } : {}),
            };
        };
    }
    async persistedLidsOf(jid) {
        const parsed = (0, wa_id_1.parseWaId)(jid);
        if (parsed.kind === 'lid')
            return [`${parsed.userPart}@lid`];
        if (parsed.kind !== 'user')
            return [];
        return (await this.lidMappingStore.findLidsForPhone(parsed.userPart)).map(lid => `${lid}@lid`);
    }
    async clearChatMessages(id, chatId) {
        await this.findOne(id);
        const engine = this.requireEngine(id);
        const cutoff = new Date();
        const ok = await engine
            .clearChatMessages(chatId, this.storedLastMessage(id, chatId, engine))
            .finally(() => this.chatListings.drop(id));
        if (ok)
            await this.purgeStoredChat(id, chatId, cutoff);
        return ok;
    }
    async archiveChat(id, chatId, archive) {
        await this.findOne(id);
        const engine = this.requireEngine(id);
        return engine
            .archiveChat(chatId, archive, this.storedLastMessage(id, chatId, engine))
            .finally(() => this.chatListings.drop(id));
    }
    async muteChat(id, chatId, muteUntil) {
        await this.findOne(id);
        const engine = this.requireEngine(id);
        return engine.muteChat(chatId, muteUntil).finally(() => this.chatListings.drop(id));
    }
    async pinChat(id, chatId, pin) {
        await this.findOne(id);
        const engine = this.requireEngine(id);
        return engine.pinChat(chatId, pin).finally(() => this.chatListings.drop(id));
    }
    async deleteChat(id, chatId) {
        await this.findOne(id);
        const engine = this.requireEngine(id);
        const cutoff = new Date();
        const ok = await engine.deleteChat(chatId, this.storedLastMessage(id, chatId, engine)).finally(() => {
            this.chatListings.drop(id);
            this.engines.groupListings.drop(id);
        });
        if (ok)
            await this.purgeStoredChat(id, chatId, cutoff);
        return ok;
    }
    async purgeStoredChat(sessionId, chatId, cutoff) {
        try {
            await this.purgeStoredChatOnce(sessionId, chatId, cutoff);
            if (this.recovery && this.insertsKept(sessionId)) {
                this.logger.warn('Keeping the removal of a cleared chat until the messages kept from before it are stored', {
                    sessionId,
                    chatId,
                    action: 'chat_purge_kept',
                });
                this.keepPurge(sessionId, chatId, cutoff);
            }
        }
        catch (error) {
            if (this.recovery && (0, recovery_queue_1.isDatabaseUnavailable)(error)) {
                this.logger.warn('Keeping the removal of a cleared chat the database refused, to run it once it answers', {
                    sessionId,
                    chatId,
                    error: error instanceof Error ? error.message : String(error),
                    action: 'chat_purge_kept',
                });
                this.keepPurge(sessionId, chatId, cutoff);
                return;
            }
            this.logger.error('Failed to remove stored messages of a cleared chat', error instanceof Error ? error.message : String(error), { sessionId, action: 'chat_local_purge_failed' });
        }
    }
    keepPurge(sessionId, chatId, cutoff) {
        const key = (0, chat_purge_record_1.chatPurgeKey)(sessionId, chatId);
        this.recovery.park(key, new chat_purge_record_1.KeptChatPurge(key, sessionId, chatId, cutoff.getTime(), Date.now(), this.purgeSteps));
    }
    insertsKept(sessionId) {
        return ['send', 'receive', 'history'].some(lane => [...(this.recovery?.records(lane) ?? [])].some(record => record.sessionId === sessionId && record.insertsMessages?.() === true));
    }
    purgeEmissions = new Map();
    keptDeletions = new Map();
    async purgeStoredChatOnce(sessionId, chatId, cutoff) {
        const BATCH = 500;
        const bound = new Date(Math.floor(cutoff.getTime() / 1000) * 1000 - 1);
        const expanded = await (0, jid_candidates_1.resolveJidCandidates)(chatId, {
            resolveLid: lid => this.lidMappingStore.findPhoneForLid(lid),
            lidsForPhone: phone => this.lidMappingStore.findLidsForPhone(phone),
        });
        const chatIds = [...new Set([chatId, ...expanded])];
        const burstId = ++chatPurges;
        for (;;) {
            const rows = await this.messageRepository.find({
                where: { sessionId, chatId: (0, typeorm_2.In)(chatIds), createdAt: (0, typeorm_2.LessThanOrEqual)(bound) },
                select: { id: true, waMessageId: true, chatId: true, sessionId: true },
                take: BATCH,
            });
            if (rows.length === 0)
                return;
            await this.messageRepository.delete({ id: (0, typeorm_2.In)(rows.map(row => row.id)) });
            const removed = rows.map(row => ({
                id: row.id,
                waMessageId: row.waMessageId,
                chatId: row.chatId,
                sessionId: row.sessionId,
            }));
            this.emitPurged(sessionId, removed, burstId, this.keepDeletions(sessionId, removed));
            if (rows.length < BATCH)
                return;
        }
    }
    keepDeletions(sessionId, rows) {
        if (!this.journal)
            return undefined;
        const key = (0, node_crypto_1.randomUUID)();
        const batch = { s: sessionId, r: rows };
        this.keptDeletions.set(key, batch);
        this.journal.put('deletion', key, batch);
        return key;
    }
    handOverKept() {
        const journal = this.journal;
        if (!journal)
            return;
        const burstId = ++chatPurges;
        for (const [key, value] of journal.take('deletion')) {
            const batch = restoredDeletions(value);
            if (!batch) {
                journal.del('deletion', key);
                continue;
            }
            this.keptDeletions.set(key, batch);
            this.emitPurged(batch.s, batch.r, burstId, key);
        }
    }
    emitPurged(sessionId, rows, burstId, key) {
        const chain = (this.purgeEmissions.get(sessionId) ?? Promise.resolve())
            .then(async () => {
            const batch = key === undefined ? undefined : { pending: 0, queued: false };
            const settle = () => {
                if (key !== undefined && batch?.queued && batch.pending === 0)
                    this.handedOver(key);
            };
            const ended = () => {
                if (batch)
                    batch.pending--;
                settle();
            };
            const tracked = batch === undefined
                ? {}
                : {
                    onDispatch: (dispatch) => {
                        batch.pending++;
                        void dispatch.then(ended, ended);
                    },
                };
            for (const message of rows) {
                if (key !== undefined && this.stopping && this.journal?.has('deletion', key))
                    return;
                await this.hookManager
                    .execute('message:deleted', { sessionId, message }, { sessionId, source: 'SessionService', waitForRoom: true, burstId, ...tracked })
                    .catch(() => undefined);
            }
            if (batch) {
                batch.queued = true;
                settle();
            }
        })
            .finally(() => {
            if (this.purgeEmissions.get(sessionId) === chain)
                this.purgeEmissions.delete(sessionId);
        });
        this.purgeEmissions.set(sessionId, chain);
    }
    handedOver(key) {
        if (this.stopping)
            return;
        this.keptDeletions.delete(key);
        this.journal?.del('deletion', key);
    }
    async sendChatState(id, chatId, state) {
        await this.findOne(id);
        const engine = this.requireEngine(id);
        return engine.sendChatState(chatId, state);
    }
    async getStats(allowedSessions, options) {
        const scope = allowedSessions && allowedSessions.length > 0 ? allowedSessions : null;
        const qb = this.sessionRepository
            .createQueryBuilder('session')
            .select('session.status', 'status')
            .addSelect('COUNT(session.id)', 'count');
        if (scope) {
            qb.where('session.id IN (:...scope)', { scope });
        }
        const rows = await qb.groupBy('session.status').getRawMany();
        const byStatus = {};
        let total = 0;
        for (const row of rows) {
            const count = Number(row.count) || 0;
            byStatus[row.status] = count;
            total += count;
        }
        const result = {
            total,
            active: scope ? [...this.engines.keys()].filter(id => scope.includes(id)).length : this.engines.size,
            ready: byStatus[session_entity_1.SessionStatus.READY] || 0,
            disconnected: byStatus[session_entity_1.SessionStatus.DISCONNECTED] || 0,
            byStatus,
        };
        if (options?.includeMemoryUsage) {
            const memory = process.memoryUsage();
            result.memoryUsage = {
                heapUsed: Math.round(memory.heapUsed / 1024 / 1024),
                heapTotal: Math.round(memory.heapTotal / 1024 / 1024),
                rss: Math.round(memory.rss / 1024 / 1024),
            };
        }
        return result;
    }
    isActive(id) {
        return this.engines.has(id);
    }
    engineLoaded(session, now) {
        return this.isActive(session.id) || !!this.ownership?.heldByOtherLiveNode(session, now);
    }
    async leaseClockNow() {
        if (this.ownership?.isPostgres && typeof this.ownership.getDbNow === 'function') {
            return this.ownership.getDbNow();
        }
        return undefined;
    }
    getActiveSessionIds() {
        return [...this.startSlotsInUse()];
    }
    hasStartCapacity(max) {
        return this.engineLifecycle.startSlotHolders().size < max;
    }
    startSlotsInUse() {
        return new Set([...this.engineLifecycle.startSlotHolders(), ...this.startReservations.keys()]);
    }
    forgetSession(id) {
        this.ownership?.forget(id);
        this.engineLifecycle.forgetSession(id);
    }
    forgetRestoredRows(ids) {
        for (const id of ids)
            this.engineLifecycle.rows?.restored(id);
    }
    async stopOrphanEngines(sessionIds) {
        for (const id of sessionIds) {
            const request = this.requestStop(id, 'stop');
            this.takeStop(request);
            this.endStop(id, request);
        }
        return this.engineLifecycle.stopOrphanEngines(sessionIds);
    }
    async markLapsedDisconnected(sessions, goneBefore, graceMs) {
        const marked = [];
        const usePgClock = this.ownership?.isPostgres === true;
        for (const session of sessions) {
            if (!session_entity_1.ACTIVE_STATUSES.includes(session.status))
                continue;
            const unlinkedOnly = session.status === session_entity_1.SessionStatus.QR_READY;
            if (unlinkedOnly && session.phone != null)
                continue;
            if (session.nodeId == null || session.leaseExpiresAt == null)
                continue;
            if (!usePgClock && session.leaseExpiresAt >= goneBefore)
                continue;
            const leaseCutoff = typeof this.ownership?.expiredBeforeOperator === 'function'
                ? this.ownership.expiredBeforeOperator(goneBefore, graceMs)
                : (0, typeorm_2.LessThan)(goneBefore);
            let affected;
            try {
                ({ affected } = await this.sessionRepository.update({
                    id: session.id,
                    nodeId: session.nodeId,
                    leaseExpiresAt: leaseCutoff,
                    status: session.status,
                    ...(unlinkedOnly && { phone: (0, typeorm_2.IsNull)() }),
                }, { status: session_entity_1.SessionStatus.DISCONNECTED }));
            }
            catch (error) {
                this.logger.warn(`Failed to correct the status session ${session.name} was left in`, {
                    sessionId: session.id,
                    error: error instanceof Error ? error.message : String(error),
                });
                continue;
            }
            if (!affected)
                continue;
            this.logger.warn(`Session ${session.name} was left ${session.status} by a node that never came back`, {
                sessionId: session.id,
                action: 'lapsed_claim_reset',
                fromNode: session.nodeId,
            });
            this.engineLifecycle.announceStatus(session.id, session_entity_1.SessionStatus.DISCONNECTED);
            marked.push(session.id);
        }
        return marked;
    }
};
exports.SessionService = SessionService;
exports.SessionService = SessionService = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, typeorm_1.InjectRepository)(session_entity_1.Session, 'data')),
    __param(1, (0, typeorm_1.InjectRepository)(message_entity_1.Message, 'data')),
    __param(2, (0, typeorm_1.InjectDataSource)('data')),
    __param(11, (0, common_1.Optional)()),
    __param(12, (0, common_1.Optional)()),
    __param(13, (0, common_1.Optional)()),
    __param(14, (0, common_1.Optional)()),
    __param(15, (0, common_1.Optional)()),
    __param(16, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [typeorm_2.Repository,
        typeorm_2.Repository,
        typeorm_2.DataSource,
        engine_registry_service_1.EngineRegistry,
        session_liveness_watchdog_service_1.SessionLivenessWatchdog,
        session_error_store_service_1.SessionErrorStore,
        session_restriction_store_service_1.SessionRestrictionStore,
        presence_store_service_1.PresenceStore,
        hooks_1.HookManager,
        session_engine_lifecycle_service_1.SessionEngineLifecycle,
        lid_mapping_store_service_1.LidMappingStoreService,
        config_1.ConfigService,
        session_ownership_service_1.SessionOwnershipService,
        shutdown_service_1.ShutdownService,
        webhook_service_1.WebhookService,
        recovery_journal_1.RecoveryJournal,
        plugin_loader_service_1.PluginLoaderService])
], SessionService);
//# sourceMappingURL=session.service.js.map