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
exports.nodeOwnsSession = exports.SessionOwnershipService = void 0;
const common_1 = require("@nestjs/common");
const typeorm_1 = require("@nestjs/typeorm");
const config_1 = require("@nestjs/config");
const node_os_1 = require("node:os");
const typeorm_2 = require("typeorm");
const session_entity_1 = require("./entities/session.entity");
const logger_service_1 = require("../../common/services/logger.service");
const date_transformer_1 = require("../../common/transformers/date.transformer");
const shared_connection_1 = require("../../common/utils/shared-connection");
const PG_NOW_UTC = "date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC')";
const PG_EXPIRY_UTC = `${PG_NOW_UTC} + (:ttlMs * interval '1 millisecond')`;
const pgExpirySql = (ttlMs) => `${PG_NOW_UTC} + (${Math.max(0, Math.trunc(ttlMs))} * interval '1 millisecond')`;
const PG_NAIVE_TIMESTAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/;
function toEpochMs(value) {
    if (value instanceof Date) {
        const ms = value.getTime();
        return Number.isFinite(ms) ? ms : undefined;
    }
    if (typeof value === 'string' && value.length > 0) {
        const normalized = PG_NAIVE_TIMESTAMP.test(value) ? `${value.replace(' ', 'T')}Z` : value;
        const ms = Date.parse(normalized);
        return Number.isFinite(ms) ? ms : undefined;
    }
    return undefined;
}
function returnedLeaseRows(raw) {
    if (!Array.isArray(raw))
        return [];
    const rows = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object')
            continue;
        const record = item;
        if (typeof record.id !== 'string')
            continue;
        const ms = toEpochMs(record.leaseExpiresAt);
        if (ms !== undefined)
            rows.push({ id: record.id, leaseExpiresAt: ms });
    }
    return rows;
}
function leaseParam(at) {
    return date_transformer_1.DateTransformer.to(at) ?? at;
}
let SessionOwnershipService = class SessionOwnershipService {
    sessions;
    configService;
    logger = (0, logger_service_1.createLogger)('SessionOwnershipService');
    heartbeat;
    owned = new Set();
    claimGen = new Map();
    claimSeq = 0;
    latestClaim = new Map();
    releasing = new Map();
    onLeaseLost;
    onAdopted;
    lossDetectionSuspended = 0;
    engineLiveness;
    lastSeenLease = new Map();
    foreignStreak = new Map();
    duplicateReported = false;
    constructor(sessions, configService) {
        this.sessions = sessions;
        this.configService = configService;
    }
    get nodeId() {
        return this.configService?.get('session.nodeId') || process.env.NODE_ID || (0, node_os_1.hostname)();
    }
    get nodeUrl() {
        return this.configService?.get('session.nodeUrl') || process.env.NODE_URL || '';
    }
    get leaseTtlMs() {
        return this.configService?.get('session.leaseTtlMs') ?? 60_000;
    }
    get heartbeatMs() {
        return this.configService?.get('session.leaseHeartbeatMs') ?? 20_000;
    }
    get isPostgres() {
        return this.sessions.manager?.connection?.options?.type === 'postgres';
    }
    claimableWhere(now) {
        if (this.isPostgres && now === undefined) {
            return [
                { nodeId: (0, typeorm_2.IsNull)() },
                { nodeId: this.nodeId },
                { leaseExpiresAt: (0, typeorm_2.Raw)(alias => `${alias} < ${PG_NOW_UTC}`) },
            ];
        }
        return [{ nodeId: (0, typeorm_2.IsNull)() }, { nodeId: this.nodeId }, { leaseExpiresAt: (0, typeorm_2.LessThan)(now ?? new Date()) }];
    }
    async claimable(ids) {
        if (ids.length === 0)
            return [];
        const rows = await this.sessions.find({
            where: this.claimableWhere().map(clause => ({ ...clause, id: (0, typeorm_2.In)(ids) })),
            select: { id: true },
        });
        return rows.map(row => row.id);
    }
    async claim(sessionId, onClaimed) {
        const own = {};
        const claim = (async () => {
            for (let ending = this.releasing.get(sessionId); ending; ending = this.releasing.get(sessionId))
                await ending;
            const result = await this.claimOnce(sessionId, own, onClaimed);
            if (result !== 'superseded')
                return result;
            if (!this.claimGen.has(sessionId))
                return false;
            const holder = this.latestClaim.get(sessionId);
            if (holder && holder !== own.claim)
                return holder;
            return this.owned.has(sessionId);
        })();
        own.claim = claim;
        if (own.tookGeneration)
            this.latestClaim.set(sessionId, claim);
        const settled = () => {
            if (this.latestClaim.get(sessionId) === claim)
                this.latestClaim.delete(sessionId);
        };
        claim.then(settled, settled);
        return claim;
    }
    async claimOnce(sessionId, own, onClaimed) {
        const usePgClock = this.isPostgres;
        const now = new Date();
        const leaseExpiresAt = new Date(now.getTime() + this.leaseTtlMs);
        if (this.owned.has(sessionId) || this.claimGen.has(sessionId)) {
            const generation = this.claimGen.get(sessionId);
            const inFlight = !this.owned.has(sessionId);
            const renew = () => this.sessions.update({ id: sessionId, nodeId: this.nodeId }, usePgClock ? { leaseExpiresAt: () => pgExpirySql(this.leaseTtlMs) } : { leaseExpiresAt });
            let renewed = await renew();
            if (renewed.affected !== 1 &&
                inFlight &&
                this.owned.has(sessionId) &&
                this.claimGen.get(sessionId) === generation) {
                renewed = await renew();
            }
            if (this.claimGen.get(sessionId) !== generation)
                return 'superseded';
            if (renewed.affected === 1) {
                this.owned.add(sessionId);
                if (!this.claimGen.has(sessionId))
                    this.claimGen.set(sessionId, ++this.claimSeq);
                if (usePgClock) {
                    this.lastSeenLease.delete(sessionId);
                }
                else {
                    this.lastSeenLease.set(sessionId, leaseExpiresAt.getTime());
                }
                onClaimed?.(this.captureClaim(sessionId));
                return true;
            }
        }
        const generation = ++this.claimSeq;
        this.claimGen.set(sessionId, generation);
        own.tookGeneration = true;
        if (own.claim)
            this.latestClaim.set(sessionId, own.claim);
        let followUp = false;
        let writtenExpiry = usePgClock ? undefined : leaseExpiresAt.getTime();
        const claimed = await this.withAdoption(async (sessions, manager) => {
            if (manager) {
                await sessions
                    .createQueryBuilder()
                    .update(session_entity_1.Session)
                    .set({ updatedAt: () => '"updatedAt"' })
                    .where({ id: sessionId })
                    .execute();
            }
            const previous = this.onAdopted
                ? await sessions.findOne({
                    where: { id: sessionId },
                    select: { id: true, nodeId: true, leaseExpiresAt: true },
                })
                : null;
            if (this.claimGen.get(sessionId) !== generation)
                return 'superseded';
            const result = usePgClock
                ? await sessions
                    .createQueryBuilder()
                    .update(session_entity_1.Session)
                    .set({
                    nodeId: this.nodeId,
                    claimedAt: () => `CASE WHEN "nodeId" = :me THEN "claimedAt" ELSE ${PG_NOW_UTC} END`,
                    leaseExpiresAt: () => PG_EXPIRY_UTC,
                    nodeUrl: this.nodeUrl || null,
                })
                    .where('id = :id', { id: sessionId })
                    .andWhere(`("nodeId" IS NULL OR "nodeId" = :me OR "leaseExpiresAt" < ${PG_NOW_UTC})`, {
                    me: this.nodeId,
                })
                    .setParameter('ttlMs', this.leaseTtlMs)
                    .returning('"id", "leaseExpiresAt"')
                    .execute()
                : await sessions
                    .createQueryBuilder()
                    .update(session_entity_1.Session)
                    .set({
                    nodeId: this.nodeId,
                    claimedAt: () => 'CASE WHEN "nodeId" = :me THEN "claimedAt" ELSE :now END',
                    leaseExpiresAt,
                    nodeUrl: this.nodeUrl || null,
                })
                    .where('id = :id', { id: sessionId })
                    .andWhere('("nodeId" IS NULL OR "nodeId" = :me OR "leaseExpiresAt" < :now)', {
                    me: this.nodeId,
                    now: leaseParam(now),
                })
                    .execute();
            const claimed = (result.affected ?? 0) > 0;
            if (claimed && usePgClock) {
                writtenExpiry = returnedLeaseRows(result.raw)[0]?.leaseExpiresAt;
            }
            const foreignPrevious = claimed && previous?.nodeId != null && previous.nodeId !== this.nodeId && previous.leaseExpiresAt != null;
            const previousLapsed = !foreignPrevious
                ? false
                : usePgClock
                    ? manager != null || previous.leaseExpiresAt < (await this.getDbNow())
                    : previous.leaseExpiresAt < now;
            const adopted = foreignPrevious && previousLapsed;
            if (adopted) {
                if (manager)
                    await this.followAdoption(sessionId, manager);
                else
                    followUp = true;
            }
            if (this.claimGen.get(sessionId) !== generation)
                return 'superseded';
            return claimed;
        }).catch(async (error) => {
            if (this.claimGen.get(sessionId) === generation) {
                if (this.owned.has(sessionId))
                    await this.renew();
                else
                    this.claimGen.delete(sessionId);
            }
            throw error;
        });
        if (claimed === 'superseded' || this.claimGen.get(sessionId) !== generation) {
            if (followUp)
                void this.followAdoption(sessionId);
            return 'superseded';
        }
        if (claimed) {
            this.owned.add(sessionId);
            if (writtenExpiry !== undefined)
                this.lastSeenLease.set(sessionId, writtenExpiry);
            onClaimed?.(this.captureClaim(sessionId));
            if (followUp)
                void this.followAdoption(sessionId);
        }
        else {
            if (this.owned.has(sessionId))
                await this.renew();
            else
                this.claimGen.delete(sessionId);
        }
        return claimed;
    }
    async prepareStart(sessionId, desiredState) {
        if (this.isPostgres) {
            const startedAt = performance.now();
            const { affected } = await this.sessions.update({
                id: sessionId,
                nodeId: this.nodeId,
                leaseExpiresAt: (0, typeorm_2.Raw)(alias => `${alias} > ${PG_NOW_UTC}`),
                desiredState: desiredState ?? (0, typeorm_2.IsNull)(),
            }, {
                desiredState: null,
                leaseExpiresAt: () => pgExpirySql(this.leaseTtlMs),
            });
            if (affected !== 1 || performance.now() - startedAt >= this.leaseTtlMs)
                return false;
            this.lastSeenLease.delete(sessionId);
            return true;
        }
        const now = new Date();
        const leaseExpiresAt = new Date(now.getTime() + this.leaseTtlMs);
        const { affected } = await this.sessions.update({
            id: sessionId,
            nodeId: this.nodeId,
            leaseExpiresAt: (0, typeorm_2.MoreThan)(now),
            desiredState: desiredState ?? (0, typeorm_2.IsNull)(),
        }, { desiredState: null, leaseExpiresAt });
        if (affected !== 1 || leaseExpiresAt <= new Date())
            return false;
        this.lastSeenLease.set(sessionId, leaseExpiresAt.getTime());
        return true;
    }
    async stopExpiredForeignClaim(sessionId) {
        const foreign = {
            id: sessionId,
            nodeId: (0, typeorm_2.Not)(this.nodeId),
            desiredState: (0, typeorm_2.Or)((0, typeorm_2.IsNull)(), (0, typeorm_2.Not)((0, typeorm_2.In)(['deleting', 'deleting-stopped']))),
        };
        return this.withAdoption(async (sessions, manager) => {
            const { affected } = await sessions.update([
                { ...foreign, leaseExpiresAt: (0, typeorm_2.IsNull)() },
                {
                    ...foreign,
                    leaseExpiresAt: this.isPostgres ? (0, typeorm_2.Raw)(alias => `${alias} <= ${PG_NOW_UTC}`) : (0, typeorm_2.LessThanOrEqual)(new Date()),
                },
            ], { desiredState: 'stopped', nodeId: null, claimedAt: null, leaseExpiresAt: null, nodeUrl: null });
            if (affected !== 1)
                return false;
            await this.followAdoption(sessionId, manager);
            return true;
        });
    }
    async release(sessionId, ownsClaim) {
        if (ownsClaim) {
            const dataSource = this.sessions.manager.connection;
            if (!(await (0, shared_connection_1.awaitNoOpenTransaction)(dataSource)))
                throw new Error('Another database transaction stayed open');
            await dataSource.transaction(async (manager) => {
                const { affected } = await manager
                    .createQueryBuilder()
                    .update(session_entity_1.Session)
                    .set({ nodeId: this.nodeId, updatedAt: () => '"updatedAt"' })
                    .where({ id: sessionId, nodeId: this.nodeId })
                    .execute();
                if (!ownsClaim())
                    return;
                if (affected === 1) {
                    await manager.update(session_entity_1.Session, { id: sessionId, nodeId: this.nodeId }, { nodeId: null, claimedAt: null, leaseExpiresAt: null, nodeUrl: null });
                }
                if (ownsClaim()) {
                    this.owned.delete(sessionId);
                    this.claimGen.delete(sessionId);
                }
            });
            return;
        }
        this.owned.delete(sessionId);
        this.claimGen.delete(sessionId);
        await this.whileReleasing([sessionId], this.clearRow(sessionId, new Date()));
    }
    async clearRow(sessionId, now) {
        const cleared = { nodeId: null, claimedAt: null, leaseExpiresAt: null, nodeUrl: null };
        const own = await this.sessions
            .createQueryBuilder()
            .update(session_entity_1.Session)
            .set({
            ...cleared,
            desiredState: () => `CASE WHEN "desiredState" = 'deleting-stopped' THEN 'stopped' ELSE "desiredState" END`,
        })
            .where('id = :id', { id: sessionId })
            .andWhere('"nodeId" = :me', { me: this.nodeId })
            .execute();
        if ((own.affected ?? 0) > 0)
            return;
        await this.withAdoption(async (sessions, manager) => {
            const lapsedQuery = sessions
                .createQueryBuilder()
                .update(session_entity_1.Session)
                .set(cleared)
                .where('id = :id', { id: sessionId });
            if (this.isPostgres) {
                lapsedQuery.andWhere(`"nodeId" IS NOT NULL AND "nodeId" <> :me AND "leaseExpiresAt" < ${PG_NOW_UTC}`, {
                    me: this.nodeId,
                });
            }
            else {
                lapsedQuery.andWhere('"nodeId" IS NOT NULL AND "nodeId" <> :me AND "leaseExpiresAt" < :now', {
                    me: this.nodeId,
                    now: leaseParam(now),
                });
            }
            const lapsed = await lapsedQuery
                .andWhere('("desiredState" IS NULL OR "desiredState" NOT IN (:...deleting))', {
                deleting: ['deleting', 'deleting-stopped'],
            })
                .execute();
            if ((lapsed.affected ?? 0) > 0)
                await this.followAdoption(sessionId, manager);
        });
    }
    async whileReleasing(ids, release) {
        const ended = release.then(() => undefined, () => undefined);
        const tails = ids.map(id => {
            const tail = Promise.all([this.releasing.get(id), ended]).then(() => {
                if (this.releasing.get(id) === tail)
                    this.releasing.delete(id);
            });
            this.releasing.set(id, tail);
            return tail;
        });
        await Promise.all(tails);
        await release;
    }
    forget(sessionId, ownsClaim) {
        if (ownsClaim && !ownsClaim())
            return;
        this.owned.delete(sessionId);
        this.claimGen.delete(sessionId);
    }
    async releaseAll(keep = []) {
        const kept = new Set(keep);
        const ids = [...this.owned].filter(id => !kept.has(id));
        for (const id of ids) {
            this.owned.delete(id);
            this.claimGen.delete(id);
        }
        if (ids.length === 0)
            return;
        const cleared = this.sessions
            .createQueryBuilder()
            .update(session_entity_1.Session)
            .set({ nodeId: null, claimedAt: null, leaseExpiresAt: null, nodeUrl: null })
            .where({ id: (0, typeorm_2.In)(ids), nodeId: this.nodeId })
            .execute();
        await this.whileReleasing(ids, cleared);
        this.logger.log(`Released ${ids.length} session claim(s) on shutdown`, { nodeId: this.nodeId });
    }
    startHeartbeat() {
        if (this.heartbeat)
            return;
        this.heartbeat = setInterval(() => {
            void this.renew();
        }, this.heartbeatMs);
        this.heartbeat.unref?.();
    }
    stopHeartbeat() {
        if (!this.heartbeat)
            return;
        clearInterval(this.heartbeat);
        this.heartbeat = undefined;
    }
    onLeaseLoss(handler) {
        this.onLeaseLost = handler;
    }
    onAdoption(handler, transactional = false) {
        this.onAdopted = { run: handler, transactional };
    }
    async withAdoption(work) {
        if (!this.onAdopted?.transactional)
            return work(this.sessions);
        const dataSource = this.sessions.manager.connection;
        if (!(await (0, shared_connection_1.awaitNoOpenTransaction)(dataSource)))
            throw new Error('Another database transaction stayed open');
        return dataSource.transaction(manager => work(manager.getRepository(session_entity_1.Session), manager));
    }
    async followAdoption(sessionId, manager) {
        const handler = this.onAdopted;
        if (!handler)
            return;
        const failed = (error) => {
            this.logger.warn('Session adoption follow-up failed', {
                sessionId,
                error: error instanceof Error ? error.message : String(error),
            });
        };
        if (manager && handler.transactional) {
            if (shared_connection_1.SHARED_CONNECTION_DIALECTS.has(manager.connection.options.type)) {
                try {
                    await handler.run(sessionId, manager);
                }
                catch (error) {
                    failed(error);
                }
            }
            else {
                await manager.transaction(nested => handler.run(sessionId, nested)).catch(failed);
            }
        }
        else {
            void Promise.resolve()
                .then(() => handler.run(sessionId))
                .catch(failed);
        }
    }
    suspendLossDetection() {
        this.lossDetectionSuspended++;
        let released = false;
        return () => {
            if (released)
                return;
            released = true;
            this.lossDetectionSuspended--;
        };
    }
    setEngineLiveness(probe) {
        this.engineLiveness = probe;
    }
    renewDbInFlight;
    renewCycleQueued;
    renew() {
        if (!this.renewDbInFlight && !this.renewCycleQueued) {
            return this.launchRenewCycle();
        }
        if (!this.renewCycleQueued) {
            const waitForDb = this.renewDbInFlight ?? Promise.resolve();
            const queued = waitForDb
                .catch(() => undefined)
                .then(() => {
                if (this.renewCycleQueued === queued)
                    this.renewCycleQueued = undefined;
                return this.launchRenewCycle();
            });
            this.renewCycleQueued = queued;
        }
        return this.renewCycleQueued;
    }
    launchRenewCycle() {
        const dbPass = this.runDbRenewPass().finally(() => {
            if (this.renewDbInFlight === dbPass)
                this.renewDbInFlight = undefined;
        });
        this.renewDbInFlight = dbPass;
        return dbPass.then(lost => (lost.length > 0 ? this.dispatchLeaseLost(lost) : undefined));
    }
    async runDbRenewPass() {
        const held = [...this.owned];
        const heldGen = new Map(held.map(id => [id, this.claimGen.get(id)]));
        const live = this.engineLiveness ? held.filter(id => this.engineLiveness(id)) : held;
        let kept;
        try {
            const usePgClock = this.isPostgres;
            const mineQuery = this.sessions
                .createQueryBuilder('s')
                .select(['s.id', 's.leaseExpiresAt'])
                .where('s.nodeId = :me', { me: this.nodeId });
            if (usePgClock) {
                mineQuery.andWhere(`s."leaseExpiresAt" > ${PG_NOW_UTC}`);
            }
            const mine = await mineQuery.getMany();
            this.noteForeignRenewals(mine, !usePgClock);
            if (held.length === 0)
                return [];
            if (live.length > 0) {
                if (usePgClock) {
                    const updated = await this.sessions
                        .createQueryBuilder()
                        .update(session_entity_1.Session)
                        .set({ leaseExpiresAt: () => PG_EXPIRY_UTC })
                        .where('id IN (:...ids)', { ids: live })
                        .andWhere('"nodeId" = :me', { me: this.nodeId })
                        .setParameter('ttlMs', this.leaseTtlMs)
                        .returning('"id", "leaseExpiresAt"')
                        .execute();
                    for (const row of returnedLeaseRows(updated.raw)) {
                        this.lastSeenLease.set(row.id, row.leaseExpiresAt);
                    }
                }
                else {
                    const leaseExpiresAt = new Date(Date.now() + this.leaseTtlMs);
                    await this.sessions
                        .createQueryBuilder()
                        .update(session_entity_1.Session)
                        .set({ leaseExpiresAt })
                        .where({ id: (0, typeorm_2.In)(live), nodeId: this.nodeId })
                        .execute();
                    for (const id of live)
                        this.lastSeenLease.set(id, leaseExpiresAt.getTime());
                }
            }
            const rows = await this.sessions.find({ where: { id: (0, typeorm_2.In)(held), nodeId: this.nodeId }, select: { id: true } });
            kept = new Set(rows.map(row => row.id));
        }
        catch (error) {
            this.logger.warn('Failed to renew session leases', {
                nodeId: this.nodeId,
                error: error instanceof Error ? error.message : String(error),
            });
            return [];
        }
        if (this.lossDetectionSuspended > 0)
            return [];
        const lost = held.filter(id => !kept.has(id) && this.owned.has(id) && this.claimGen.get(id) === heldGen.get(id));
        if (lost.length === 0)
            return [];
        for (const id of lost) {
            this.owned.delete(id);
            this.claimGen.delete(id);
        }
        this.logger.warn(`Lost the claim on ${lost.length} session(s); another node now holds them`, {
            nodeId: this.nodeId,
            sessionIds: lost,
        });
        return lost;
    }
    async dispatchLeaseLost(lost) {
        try {
            await this.onLeaseLost?.(lost);
        }
        catch (error) {
            this.logger.error('Failed to release engines for lost sessions', error instanceof Error ? error.stack : '', {
                nodeId: this.nodeId,
                sessionIds: lost,
            });
        }
    }
    noteForeignRenewals(rows, checkLocalExpiry = true) {
        if (this.lossDetectionSuspended > 0) {
            this.lastSeenLease.clear();
            this.foreignStreak.clear();
            return;
        }
        const now = checkLocalExpiry ? Date.now() : Number.NEGATIVE_INFINITY;
        const seen = new Set();
        const flagged = [];
        for (const row of rows) {
            const at = row.leaseExpiresAt?.getTime();
            if (at === undefined || (checkLocalExpiry && at <= now))
                continue;
            seen.add(row.id);
            const prev = this.lastSeenLease.get(row.id);
            const streak = prev !== undefined && prev !== at ? (this.foreignStreak.get(row.id) ?? 0) + 1 : 0;
            this.foreignStreak.set(row.id, streak);
            this.lastSeenLease.set(row.id, at);
            if (streak >= 2)
                flagged.push(row.id);
        }
        for (const id of [...this.lastSeenLease.keys()]) {
            if (seen.has(id))
                continue;
            this.lastSeenLease.delete(id);
            this.foreignStreak.delete(id);
        }
        if (flagged.length === 0 || this.duplicateReported)
            return;
        this.duplicateReported = true;
        this.logger.error('Another process is renewing session leases under this NODE_ID; set a unique NODE_ID per process', undefined, { action: 'duplicate_node_id', nodeId: this.nodeId, sessionIds: flagged });
    }
    async lapsedHeldByOthers(now) {
        const query = this.sessions
            .createQueryBuilder('session')
            .where('"nodeId" IS NOT NULL AND "nodeId" <> :me', { me: this.nodeId });
        if (this.isPostgres && now === undefined) {
            query.andWhere(`"leaseExpiresAt" < ${PG_NOW_UTC}`);
        }
        else {
            query.andWhere('"leaseExpiresAt" < :now', { now: leaseParam(now ?? new Date()) });
        }
        return query.getMany();
    }
    async isHeldByOtherNode(sessionId, now) {
        const query = this.sessions
            .createQueryBuilder('session')
            .where('id = :id', { id: sessionId })
            .andWhere('"nodeId" IS NOT NULL AND "nodeId" <> :me', { me: this.nodeId });
        if (this.isPostgres && now === undefined) {
            query.andWhere(`"leaseExpiresAt" > ${PG_NOW_UTC}`);
        }
        else {
            query.andWhere('"leaseExpiresAt" > :now', { now: leaseParam(now ?? new Date()) });
        }
        return (await query.getCount()) > 0;
    }
    async findLiveOwner(sessionId) {
        if (this.isPostgres) {
            return this.sessions.findOne({
                where: {
                    id: sessionId,
                    nodeId: (0, typeorm_2.Not)((0, typeorm_2.IsNull)()),
                    leaseExpiresAt: (0, typeorm_2.Raw)(alias => `${alias} > ${PG_NOW_UTC}`),
                },
                select: { id: true, nodeId: true, nodeUrl: true, leaseExpiresAt: true },
            });
        }
        const owner = await this.sessions.findOne({
            where: { id: sessionId },
            select: { id: true, nodeId: true, nodeUrl: true, leaseExpiresAt: true },
        });
        if (!owner?.nodeId || owner.leaseExpiresAt == null || owner.leaseExpiresAt <= new Date()) {
            return null;
        }
        return owner;
    }
    async hasLiveOwnClaim(sessionId) {
        if (this.isPostgres) {
            const session = await this.sessions.findOne({
                where: {
                    id: sessionId,
                    desiredState: (0, typeorm_2.IsNull)(),
                    nodeId: this.nodeId,
                    leaseExpiresAt: (0, typeorm_2.Raw)(alias => `${alias} > ${PG_NOW_UTC}`),
                },
                select: { id: true },
            });
            return session != null;
        }
        const session = await this.sessions.findOne({
            where: { id: sessionId },
            select: { id: true, desiredState: true, nodeId: true, leaseExpiresAt: true },
        });
        return (session != null &&
            !session.desiredState &&
            session.nodeId === this.nodeId &&
            session.leaseExpiresAt != null &&
            session.leaseExpiresAt > new Date());
    }
    expiredBeforeOperator(goneBefore, graceMs) {
        if (this.isPostgres) {
            const effectiveGraceMs = Math.max(0, Math.trunc(graceMs ?? Date.now() - goneBefore.getTime()));
            return (0, typeorm_2.Raw)(alias => `${alias} < (${PG_NOW_UTC} - (:graceMs * interval '1 millisecond'))`, {
                graceMs: effectiveGraceMs,
            });
        }
        return (0, typeorm_2.LessThan)(goneBefore);
    }
    async getDbNow() {
        if (!this.isPostgres)
            return new Date();
        const rows = await this.sessions.manager.query(`SELECT ${PG_NOW_UTC} AS now`);
        const ms = toEpochMs(rows[0]?.now);
        return ms !== undefined ? new Date(ms) : new Date();
    }
    heldByOtherLiveNode(session, now = new Date()) {
        return (session.nodeId != null &&
            session.nodeId !== this.nodeId &&
            session.leaseExpiresAt != null &&
            session.leaseExpiresAt > now);
    }
    async heldByOtherNodes(now) {
        const query = this.sessions
            .createQueryBuilder('session')
            .select('session.id', 'id')
            .where('"nodeId" IS NOT NULL AND "nodeId" <> :me', { me: this.nodeId });
        if (this.isPostgres && now === undefined) {
            query.andWhere(`"leaseExpiresAt" > ${PG_NOW_UTC}`);
        }
        else {
            query.andWhere('"leaseExpiresAt" > :now', { now: leaseParam(now ?? new Date()) });
        }
        const rows = await query.getRawMany();
        return rows.map(row => row.id);
    }
    ownedIds() {
        return [...this.owned];
    }
    captureClaim(sessionId) {
        const generation = this.claimGen.get(sessionId);
        return () => generation !== undefined && this.owned.has(sessionId) && this.claimGen.get(sessionId) === generation;
    }
    owns(sessionId) {
        return this.owned.has(sessionId);
    }
};
exports.SessionOwnershipService = SessionOwnershipService;
exports.SessionOwnershipService = SessionOwnershipService = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, typeorm_1.InjectRepository)(session_entity_1.Session, 'data')),
    __param(1, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [typeorm_2.Repository,
        config_1.ConfigService])
], SessionOwnershipService);
const nodeOwnsSession = (ownership, sessionId) => !ownership || ownership.owns(sessionId);
exports.nodeOwnsSession = nodeOwnsSession;
//# sourceMappingURL=session-ownership.service.js.map