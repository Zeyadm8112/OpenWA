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
exports.LidMappingStoreService = exports.LID_MAPPING_CACHE_DEFAULT = void 0;
const common_1 = require("@nestjs/common");
const typeorm_1 = require("@nestjs/typeorm");
const typeorm_2 = require("typeorm");
const lid_mapping_entity_1 = require("./lid-mapping.entity");
const wa_id_1 = require("./wa-id");
const logger_service_1 = require("../../common/services/logger.service");
const request_context_1 = require("../../common/services/request-context");
const configuration_1 = require("../../config/configuration");
exports.LID_MAPPING_CACHE_DEFAULT = 5000;
const LID_QUERY_CHUNK = 500;
const LID_WRITE_WARN_MS = 60_000;
const SECOND_LID_WINDOW_MS = 250;
const SECOND_LID_OWED_MAX = 10_000;
const SECOND_LID_REPORTED_MS = 10 * 60_000;
const SECOND_LID_REPORTED_MAX = 2000;
function setNewest(map, key, value, max) {
    map.delete(key);
    map.set(key, value);
    if (map.size <= max)
        return undefined;
    const oldest = map.keys().next().value;
    map.delete(oldest);
    return oldest;
}
const DROPPED_MARK_BITS = 1 << 20;
function markBit(lid) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < lid.length; i++)
        hash = Math.imul(hash ^ lid.charCodeAt(i), 0x01000193);
    return hash >>> 12;
}
function chunk(items, size = LID_QUERY_CHUNK) {
    const out = [];
    for (let i = 0; i < items.length; i += size)
        out.push(items.slice(i, i + size));
    return out;
}
let LidMappingStoreService = class LidMappingStoreService {
    repo;
    logger = (0, logger_service_1.createLogger)('LidMappingStore');
    lidToPhone = new Map();
    unreported = new Set();
    phoneToLids = new Map();
    pendingLookups = new Set();
    absentFromTable = new Set();
    unsettledWrites = new Map();
    racedLookups = new Set();
    seenBy = new Map();
    failedWrites = new Set();
    failedPhones = new Map();
    droppedMarks;
    markDropWarning = { at: -Infinity, held: 0 };
    recovered = new Set();
    recoveryDropWarning = { at: -Infinity, held: 0 };
    turns = new Map();
    reloadsOut = new Set();
    reloadSeq = 0;
    opSeq = 0;
    mappingEpoch = new Map();
    nextEpoch = 0;
    writeWarning = { at: -Infinity, held: 0 };
    secondLidOwed = new Map();
    secondLidDropWarning = { at: -Infinity, held: 0 };
    secondLidReadWarning = { at: -Infinity, held: 0 };
    secondLidChecks = new Map();
    secondLidTimer;
    secondLidWindowMs = SECOND_LID_WINDOW_MS;
    secondLidReported = new Map();
    secondLidClosing = false;
    secondLidListener;
    mappingLearnedListeners = new Set();
    now = () => performance.now();
    maxCachedLids;
    constructor(repo) {
        this.repo = repo;
        this.maxCachedLids = (0, configuration_1.resolveNonNegativeIntEnv)(process.env.LID_MAPPING_CACHE_MAX, exports.LID_MAPPING_CACHE_DEFAULT);
    }
    async onModuleInit() {
        await this.reload();
    }
    onModuleDestroy() {
        this.secondLidClosing = true;
        clearTimeout(this.secondLidTimer);
    }
    async reload() {
        this.reloadSeq++;
        this.absentFromTable.clear();
        const raced = new Set(this.unsettledWrites.keys());
        this.reloadsOut.add(raced);
        try {
            const rows = await this.repo.find({
                order: { updatedAt: 'DESC' },
                take: this.maxCachedLids > 0 ? this.maxCachedLids : undefined,
            });
            this.reloadSeq++;
            this.lidToPhone.clear();
            this.unreported.clear();
            this.phoneToLids.clear();
            this.seenBy.clear();
            this.mappingEpoch.clear();
            this.failedWrites.clear();
            for (const lid of [...this.failedPhones.keys()])
                if (!raced.has(lid))
                    this.failedPhones.delete(lid);
            const racedDrops = [...raced].filter(lid => this.markDropped(lid));
            this.droppedMarks?.fill(0);
            for (const lid of racedDrops)
                this.recordDropped(lid);
            for (const writing of this.unsettledWrites.values()) {
                delete writing.latestReport;
                delete writing.latestOperation;
            }
            this.absentFromTable.clear();
            for (const row of rows.reverse()) {
                if (!raced.has(row.lid))
                    this.index(row.lid, row.phone, row.sessionId, row.isReported);
            }
            this.logger.log(`Loaded ${rows.length} lid->phone mappings into cache${this.maxCachedLids ? ` (cap ${this.maxCachedLids})` : ''}`);
        }
        catch (err) {
            this.logger.warn(`Could not preload lid->phone mappings: ${err instanceof Error ? err.message : String(err)}`);
        }
        finally {
            this.reloadsOut.delete(raced);
        }
    }
    getCached(lid) {
        if (this.lidToPhone.has(lid)) {
            const phone = this.lidToPhone.get(lid);
            this.lidToPhone.delete(lid);
            this.lidToPhone.set(lid, phone);
            return phone && this.markedOut(lid, phone) ? null : phone;
        }
        this.warmFromTable(lid);
        return undefined;
    }
    resolveLid(jid) {
        const lid = (0, wa_id_1.userPart)(jid);
        return this.unreported.has(lid) ? null : (this.getCached(lid) ?? null);
    }
    lidsForPhone(phone) {
        const set = this.phoneToLids.get(phone);
        return set ? [...set].filter(lid => !this.unreported.has(lid) && !this.markedOut(lid, phone)) : [];
    }
    markedOut(lid, phone) {
        const mark = this.failedPhones.get(lid);
        return mark !== undefined && mark !== phone;
    }
    async findLidsForPhone(phone) {
        try {
            return (await this.readLidsForPhones([phone]))[phone];
        }
        catch (err) {
            this.logger.warn(`Could not read lids for a phone: ${err instanceof Error ? err.message : String(err)}`);
            return this.lidsForPhone(phone);
        }
    }
    async phonesForLidsPersisted(lids) {
        const out = {};
        if (lids.length === 0)
            return out;
        for (const lid of lids)
            out[lid] = this.mirrorPhone(lid, this.lidToPhone.get(lid));
        try {
            for (const batch of chunk(lids)) {
                const rows = await this.repo.find({ where: { lid: (0, typeorm_2.In)(batch) } });
                for (const lid of batch)
                    out[lid] = null;
                for (const row of rows)
                    out[row.lid] = this.rowPhone(row.lid, row.phone, row.isReported);
            }
        }
        catch {
        }
        return out;
    }
    async lidsForPhonesPersisted(phones) {
        try {
            return await this.readLidsForPhones(phones);
        }
        catch {
            return Object.fromEntries(phones.map(phone => [phone, this.lidsForPhone(phone)]));
        }
    }
    mirrorPhone(lid, held) {
        return !held || this.unreported.has(lid) ? null : this.rowPhone(lid, held, true);
    }
    async readLidsForPhones(phones) {
        const out = Object.fromEntries(phones.map(phone => [phone, new Set()]));
        for (const batch of chunk(phones)) {
            for (const { lid, phone, isReported } of await this.repo.find({ where: { phone: (0, typeorm_2.In)(batch) } })) {
                if (!phone || !out[phone])
                    continue;
                if (this.rowPhone(lid, phone, isReported) === phone)
                    out[phone].add(lid);
            }
        }
        return Object.fromEntries(phones.map(phone => [phone, [...out[phone]]]));
    }
    unstored(lid) {
        return this.unsettledWrites.has(lid) || this.failedWrites.has(lid) || this.failedPhones.has(lid);
    }
    heldPhone(lid) {
        return (this.failedPhones.get(lid) ??
            (this.lidToPhone.has(lid) ? this.lidToPhone.get(lid) : this.unsettledWrites.get(lid)?.reportPhone));
    }
    rowVetoes() {
        const unstored = new Set([...this.unsettledWrites.keys(), ...this.failedWrites, ...this.failedPhones.keys()]);
        const held = [];
        for (const lid of unstored) {
            const phone = this.heldPhone(lid);
            if (phone !== undefined)
                held.push([lid, phone]);
        }
        return {
            unreported: [...unstored].filter(lid => this.unreported.has(lid)),
            revoking: [...this.unsettledWrites].filter(([, writing]) => writing.revoking).map(([lid]) => lid),
            held,
        };
    }
    rowPhone(lid, phone, isReported = false) {
        if (!isReported || (this.unreported.has(lid) && this.unstored(lid)))
            return null;
        const writing = this.unsettledWrites.get(lid);
        if (writing?.revoking)
            return null;
        if (this.markDropped(lid) &&
            !this.lidToPhone.has(lid) &&
            !this.failedPhones.has(lid) &&
            !(writing?.reportPhone && !writing.failed))
            return null;
        const cached = this.heldPhone(lid);
        return this.unstored(lid) && cached !== undefined && cached !== phone ? null : phone;
    }
    async findPhoneForLid(jid) {
        const lid = (0, wa_id_1.userPart)(jid);
        try {
            const row = await this.repo.findOne({ where: { lid } });
            return row ? this.rowPhone(lid, row.phone, row.isReported) : null;
        }
        catch (err) {
            this.logger.warn(`Could not read the phone for a lid: ${err instanceof Error ? err.message : String(err)}`);
        }
        return this.resolveLid(lid);
    }
    async rememberIfUnknown(lid, phone, sessionId) {
        if (!lid)
            return true;
        const cached = this.lidToPhone.get(lid);
        const lookup = { phone };
        if (cached && cached !== phone) {
            this.unreported.add(lid);
            this.seenBy.set(lid, new Set());
            this.mappingEpoch.set(lid, ++this.nextEpoch);
        }
        const reporters = this.seenBy.get(lid);
        const writing = this.beginWrite(lid, lookup);
        if (cached && cached !== phone)
            writing.revoking = lookup;
        try {
            const { affected } = await this.inTurn(lid, async () => {
                await this.repo
                    .createQueryBuilder()
                    .insert()
                    .values({ lid, phone, sessionId: sessionId ?? null, updatedAt: new Date() })
                    .orIgnore()
                    .execute();
                return this.repo.update({ lid, phone: (0, typeorm_2.Raw)(column => `${column} <> :lookupPhone`, { lookupPhone: phone }), isReported: true }, { isReported: false, updatedAt: () => '"updatedAt"' });
            });
            if (affected &&
                writing.latestOperation === lookup &&
                this.seenBy.get(lid) === reporters &&
                this.lidToPhone.has(lid))
                this.unreported.add(lid);
            this.absentFromTable.delete(lid);
            return true;
        }
        catch (err) {
            writing.failed = true;
            const held = this.failedPhones.get(lid);
            const named = held === phone || (held === undefined && !this.markDropped(lid));
            this.keepMark(lid, named && (!writing.reportPhone || writing.reportPhone === phone) ? phone : '');
            this.warnWriteFailed(`Could not store lid mapping: ${err instanceof Error ? err.message : String(err)}`);
            return false;
        }
        finally {
            this.endWrite(lid, writing);
        }
    }
    async remember(lid, phone, sessionId) {
        if (!lid)
            return true;
        const cached = this.lidToPhone.get(lid);
        const seen = !this.unreported.has(lid) &&
            cached === phone &&
            (phone === null || !sessionId || this.seenBy.get(lid)?.has(sessionId));
        const earlier = this.unsettledWrites.get(lid)?.check ?? this.secondLidOwed.get(lid);
        const gaining = phone !== null && (cached !== phone || this.unreported.has(lid) || (!!earlier && earlier.phone !== phone));
        const owed = gaining ? { phone, sessionId: sessionId ?? null, queued: false } : earlier;
        if (!seen && phone !== null)
            this.index(lid, phone, null);
        if (phone !== null) {
            this.failedWrites.add(lid);
            this.failedPhones.delete(lid);
        }
        const reporters = this.seenBy.get(lid);
        const report = { phone };
        const writing = this.beginWrite(lid, report, true);
        let epoch = this.mappingEpoch.get(lid);
        if (phone !== null && epoch === undefined) {
            epoch = ++this.nextEpoch;
            this.mappingEpoch.set(lid, epoch);
        }
        if (phone !== null) {
            writing.reportPhone = phone;
            if (!seen)
                writing.revoking = undefined;
        }
        if (gaining) {
            writing.check = owed;
            this.secondLidOwed.delete(lid);
        }
        try {
            await this.inTurn(lid, async () => {
                if (seen && phone !== null) {
                    const changed = '"lid_mappings"."phone" IS NULL OR "lid_mappings"."phone" <> EXCLUDED."phone"';
                    const [insert, parameters] = this.repo
                        .createQueryBuilder('lid_mappings')
                        .insert()
                        .values({ lid, phone, sessionId: sessionId ?? null, isReported: true, updatedAt: new Date() })
                        .getQueryAndParameters();
                    await this.repo.query(insert +
                        ` ON CONFLICT ("lid") DO UPDATE SET "phone" = EXCLUDED."phone", "isReported" = true, ` +
                        `"sessionId" = CASE WHEN ${changed} THEN EXCLUDED."sessionId" ELSE "lid_mappings"."sessionId" END, ` +
                        `"updatedAt" = CASE WHEN ${changed} THEN EXCLUDED."updatedAt" ELSE "lid_mappings"."updatedAt" END ` +
                        `WHERE ${changed} OR "lid_mappings"."isReported" = false`, parameters);
                }
                else if (phone === null)
                    await this.clear(lid, sessionId ?? null, seen, report);
                else {
                    await this.repo.upsert({ lid, phone, sessionId: sessionId ?? null, isReported: true, updatedAt: new Date() }, ['lid']);
                }
            });
            if (phone !== null) {
                this.failedPhones.delete(lid);
                if (writing.latestActual === report)
                    this.recover(lid);
            }
            if (phone !== null) {
                const operation = writing.latestOperation;
                const opSeq = writing.latestOpSeq;
                let reported = !this.unreported.has(lid);
                if (!reported &&
                    this.mappingEpoch.get(lid) === epoch &&
                    writing.latestReport === report &&
                    operation?.phone === phone) {
                    const row = await this.repo.findOne({ where: { lid } }).catch(() => null);
                    reported = row?.isReported === true && row.phone === phone;
                }
                if (reported &&
                    this.mappingEpoch.get(lid) === epoch &&
                    writing.latestOpSeq === opSeq &&
                    writing.latestReport === report &&
                    writing.latestOperation === operation &&
                    operation?.phone === phone) {
                    this.failedWrites.delete(lid);
                    this.unreported.delete(lid);
                }
                if (sessionId && reporters && this.seenBy.get(lid) === reporters)
                    reporters.add(sessionId);
            }
            const again = writing.latestReport === report ? this.secondLidOwed.get(lid) : undefined;
            if (owed && owed.phone === phone)
                this.queueSecondLid(lid, owed);
            if (again?.phone === phone)
                this.queueSecondLid(lid, again);
            if (phone !== null)
                this.notifyMappingLearned(lid, phone);
            return true;
        }
        catch (err) {
            writing.failed = true;
            if (phone !== null &&
                writing.reportPhone === phone &&
                (this.failedWrites.has(lid) || !this.lidToPhone.has(lid))) {
                this.keepMark(lid, phone);
            }
            this.warnWriteFailed(`Failed to persist lid->phone mapping for ${lid}: ${err instanceof Error ? err.message : String(err)}`);
            return false;
        }
        finally {
            if (owed?.queued && writing.check === owed)
                writing.check = undefined;
            this.endWrite(lid, writing);
        }
    }
    inTurn(lid, statements) {
        const previous = this.turns.get(lid);
        const run = previous ? previous.then(statements) : statements();
        const ended = run.then(() => undefined, () => undefined);
        this.turns.set(lid, ended);
        void ended.then(() => {
            if (this.turns.get(lid) === ended)
                this.turns.delete(lid);
        });
        return run;
    }
    beginWrite(lid, operation, actual = false) {
        const writing = this.unsettledWrites.get(lid) ?? { count: 0 };
        writing.count++;
        writing.latestOperation = operation;
        writing.latestOpSeq = ++this.opSeq;
        if (actual) {
            writing.latestReport = operation;
            writing.latestActual = operation;
        }
        this.unsettledWrites.set(lid, writing);
        for (const raced of this.reloadsOut)
            raced.add(lid);
        if (this.pendingLookups.has(lid))
            this.racedLookups.add(lid);
        return writing;
    }
    endWrite(lid, writing) {
        if (this.unsettledWrites.get(lid) !== writing || --writing.count > 0)
            return;
        this.unsettledWrites.delete(lid);
        if (!writing.failed && writing.reportPhone !== undefined && this.lidToPhone.get(lid) === writing.reportPhone)
            this.failedWrites.delete(lid);
        if (writing.check && !writing.check.queued)
            this.oweSecondLid(lid, writing.check);
    }
    async clear(lid, sessionId, preserveEmpty, report) {
        const updatedAt = new Date();
        await this.repo
            .createQueryBuilder()
            .insert()
            .values({ lid, phone: null, sessionId, isReported: true, updatedAt })
            .orIgnore()
            .execute();
        const replaceable = [
            { lid, phone: (0, typeorm_2.IsNull)() },
            { lid, sessionId: (0, typeorm_2.IsNull)() },
            {
                lid,
                sessionId: (0, typeorm_2.Raw)(owner => `${owner} NOT IN (SELECT CAST(s."id" AS TEXT) FROM sessions s WHERE s."phone" IS NOT NULL)`),
            },
            ...(sessionId ? [{ lid, sessionId }] : []),
        ];
        const eligible = preserveEmpty
            ? replaceable.slice(1).map(where => ({ ...where, phone: (0, typeorm_2.Not)((0, typeorm_2.IsNull)()) }))
            : replaceable;
        const { affected } = await this.repo.update(eligible, { phone: null, sessionId, isReported: true, updatedAt });
        if (!affected)
            return;
        const writing = this.unsettledWrites.get(lid);
        if (writing?.latestActual === report) {
            writing.reportPhone = undefined;
            writing.revoking = undefined;
        }
        const latest = writing?.latestActual;
        if (latest !== report && latest?.phone !== null)
            return;
        const cached = this.lidToPhone.get(lid);
        this.lidToPhone.delete(lid);
        this.unreported.delete(lid);
        this.seenBy.delete(lid);
        this.mappingEpoch.delete(lid);
        this.failedWrites.delete(lid);
        this.failedPhones.delete(lid);
        if (cached)
            this.unindex(lid, cached);
        this.absentFromTable.delete(lid);
    }
    onSecondLid(listener) {
        this.secondLidListener = listener;
    }
    onMappingLearned(listener) {
        this.mappingLearnedListeners.add(listener);
        return () => {
            this.mappingLearnedListeners.delete(listener);
        };
    }
    notifyMappingLearned(lid, phone) {
        if (this.mappingLearnedListeners.size === 0)
            return;
        const mapping = { lid, phone };
        for (const listener of this.mappingLearnedListeners) {
            try {
                listener(mapping);
            }
            catch (err) {
                this.logger.warn(`Mapping-learned listener failed: ${err instanceof Error ? err.message : String(err)}`);
            }
        }
    }
    oweSecondLid(lid, check) {
        if (setNewest(this.secondLidOwed, lid, check, SECOND_LID_OWED_MAX)) {
            const message = `More than ${SECOND_LID_OWED_MAX} second-lid checks are owed; dropping the oldest`;
            this.warnAtMost(this.secondLidDropWarning, message, 'dropped');
        }
    }
    queueSecondLid(lid, check) {
        if (check.queued || this.secondLidClosing)
            return;
        check.queued = true;
        if (this.secondLidOwed.get(lid) === check)
            this.secondLidOwed.delete(lid);
        const lids = this.secondLidChecks.get(check.phone) ?? new Map();
        lids.set(lid, check);
        this.secondLidChecks.set(check.phone, lids);
        this.secondLidTimer ??= (0, request_context_1.outsideRequest)(() => setTimeout(() => void this.checkSecondLids(), this.secondLidWindowMs).unref());
    }
    get closed() {
        return this.secondLidClosing || this.repo.manager?.dataSource?.isInitialized === false;
    }
    async checkSecondLids() {
        this.secondLidTimer = undefined;
        const checks = this.secondLidChecks;
        this.secondLidChecks = new Map();
        if (this.closed)
            return;
        let found;
        try {
            found = await this.readLidsForPhones([...checks.keys()]);
        }
        catch (err) {
            for (const lids of checks.values())
                for (const [lid, check] of lids) {
                    const cached = this.lidToPhone.get(lid);
                    if (!this.secondLidOwed.has(lid) && (cached === undefined || cached === check.phone))
                        this.oweSecondLid(lid, { ...check, queued: false });
                }
            const message = `Could not check for a second lid: ${err instanceof Error ? err.message : String(err)}`;
            setTimeout(() => this.closed || this.warnAtMost(this.secondLidReadWarning, message, 'failed'), this.secondLidWindowMs).unref();
            return;
        }
        if (this.closed)
            return;
        for (const [phone, lids] of checks) {
            const queued = [...lids.keys()];
            const held = found[phone] ?? [];
            queued.forEach((newLid, i) => {
                if (!held.includes(newLid)) {
                    const check = lids.get(newLid);
                    if (check && this.lidToPhone.get(newLid) === phone && !this.secondLidOwed.has(newLid))
                        this.oweSecondLid(newLid, { ...check, queued: false });
                    return;
                }
                for (const previousLid of held) {
                    if (queued.indexOf(previousLid) >= i || !this.firstReport(phone, previousLid, newLid))
                        continue;
                    this.reportSecondLid({ phone, previousLid, newLid, sessionId: lids.get(newLid)?.sessionId ?? null });
                }
            });
        }
    }
    firstReport(phone, a, b) {
        const key = [phone, ...[a, b].sort()].join(':');
        const now = this.now();
        if (now - (this.secondLidReported.get(key) ?? -Infinity) < SECOND_LID_REPORTED_MS)
            return false;
        setNewest(this.secondLidReported, key, now, SECOND_LID_REPORTED_MAX);
        return true;
    }
    reportSecondLid(report) {
        const { phone, previousLid, newLid, sessionId } = report;
        this.logger.warn('A phone number was reported under a second privacy id', {
            sessionId: sessionId ?? undefined,
            phone,
            previousLid,
            newLid,
            action: 'second_lid_reported',
        });
        const listener = this.secondLidListener;
        if (listener) {
            void Promise.resolve()
                .then(() => listener(report))
                .catch(err => this.logger.warn(`Could not report a second lid: ${err instanceof Error ? err.message : String(err)}`));
        }
    }
    warnWriteFailed(message) {
        this.warnAtMost(this.writeWarning, message, 'failed');
    }
    warnAtMost(gate, message, verb) {
        const now = this.now();
        if (now - gate.at < LID_WRITE_WARN_MS) {
            gate.held++;
            return;
        }
        this.logger.warn(gate.held ? `${message} (${gate.held} more ${verb} since the last warning)` : message);
        gate.at = now;
        gate.held = 0;
    }
    async releaseSession(sessionId) {
        this.seenBy.clear();
        try {
            await this.repo.update({ sessionId }, { sessionId: null, updatedAt: () => '"updatedAt"' });
        }
        catch (err) {
            this.logger.warn(`Could not release lid mappings: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    warmFromTable(lid) {
        if (!lid || this.pendingLookups.has(lid) || this.absentFromTable.has(lid) || this.markDropped(lid))
            return;
        this.pendingLookups.add(lid);
        const writeInFlight = this.unsettledWrites.has(lid);
        const seq = this.reloadSeq;
        void this.repo
            .findOne({ where: { lid } })
            .then(row => {
            if (seq !== this.reloadSeq || writeInFlight || this.racedLookups.has(lid) || this.markDropped(lid))
                return;
            if (row && !this.lidToPhone.has(row.lid)) {
                this.index(row.lid, row.phone, row.sessionId, row.isReported);
                return;
            }
            if (!row && !this.lidToPhone.has(lid))
                this.noteAbsent(lid);
        })
            .catch(() => undefined)
            .finally(() => {
            this.pendingLookups.delete(lid);
            this.racedLookups.delete(lid);
        });
    }
    index(lid, phone, sessionId, isReported = true) {
        const previouslyReported = !this.unreported.has(lid);
        if (isReported)
            this.unreported.delete(lid);
        else
            this.unreported.add(lid);
        const prev = this.lidToPhone.get(lid);
        if (prev && prev !== phone) {
            this.unindex(lid, prev);
        }
        const keepSeen = isReported && previouslyReported && prev === phone;
        if (!keepSeen)
            this.mappingEpoch.set(lid, ++this.nextEpoch);
        const seen = (keepSeen && this.seenBy.get(lid)) || new Set();
        if (isReported && sessionId)
            seen.add(sessionId);
        if (phone)
            this.seenBy.set(lid, seen);
        else {
            this.seenBy.delete(lid);
            this.mappingEpoch.delete(lid);
        }
        this.lidToPhone.delete(lid);
        this.lidToPhone.set(lid, phone);
        if (phone) {
            const set = this.phoneToLids.get(phone) ?? new Set();
            set.add(lid);
            this.phoneToLids.set(phone, set);
        }
        this.absentFromTable.delete(lid);
        this.evictIfOverCap();
    }
    noteAbsent(lid) {
        if (!this.maxCachedLids)
            return;
        this.absentFromTable.add(lid);
        while (this.absentFromTable.size > this.maxCachedLids) {
            const oldest = this.absentFromTable.values().next().value;
            if (oldest === undefined)
                break;
            this.absentFromTable.delete(oldest);
        }
    }
    evictIfOverCap() {
        if (!this.maxCachedLids)
            return;
        while (this.lidToPhone.size > this.maxCachedLids) {
            const oldest = this.lidToPhone.keys().next().value;
            if (oldest === undefined)
                break;
            this.evict(oldest);
        }
    }
    evict(lid) {
        const phone = this.lidToPhone.get(lid);
        this.lidToPhone.delete(lid);
        this.unreported.delete(lid);
        this.seenBy.delete(lid);
        this.mappingEpoch.delete(lid);
        this.failedWrites.delete(lid);
        const writing = this.unsettledWrites.get(lid);
        if (writing) {
            delete writing.latestReport;
            delete writing.latestOperation;
        }
        if (phone)
            this.unindex(lid, phone);
    }
    keepMark(lid, phone) {
        const dropped = setNewest(this.failedPhones, lid, phone, this.maxCachedLids || Infinity);
        if (dropped === undefined)
            return;
        this.recordDropped(dropped);
        if (this.lidToPhone.has(dropped))
            this.evict(dropped);
        this.warnAtMost(this.markDropWarning, `Failed lid writes are remembered for ${this.maxCachedLids} lids at most (LID_MAPPING_CACHE_MAX): the oldest is ` +
            'forgotten, and its lid answers no phone until it is reported again or the mapping reloads', 'dropped');
    }
    recover(lid) {
        if (!this.recovered.delete(lid) && !this.markDropped(lid))
            return;
        this.recovered.add(lid);
        if (this.recovered.size <= (this.maxCachedLids || Infinity))
            return;
        this.recovered.delete(this.recovered.values().next().value);
        this.warnAtMost(this.recoveryDropWarning, `Lids reported again after their failed write was forgotten are remembered for ${this.maxCachedLids} ` +
            'lids at most (LID_MAPPING_CACHE_MAX): the oldest is forgotten again, and once it has no cache entry its lid ' +
            'answers no phone until it is reported again or the mapping reloads', 'dropped');
    }
    recordDropped(lid) {
        this.recovered.delete(lid);
        const bit = markBit(lid);
        this.droppedMarks ??= new Uint8Array(DROPPED_MARK_BITS >> 3);
        this.droppedMarks[bit >> 3] |= 1 << (bit & 7);
    }
    markDropped(lid) {
        if (!this.droppedMarks || this.recovered.has(lid))
            return false;
        const bit = markBit(lid);
        return (this.droppedMarks[bit >> 3] & (1 << (bit & 7))) !== 0;
    }
    unindex(lid, phone) {
        const set = this.phoneToLids.get(phone);
        if (set?.delete(lid) && set.size === 0)
            this.phoneToLids.delete(phone);
    }
};
exports.LidMappingStoreService = LidMappingStoreService;
exports.LidMappingStoreService = LidMappingStoreService = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, typeorm_1.InjectRepository)(lid_mapping_entity_1.LidMapping, 'data')),
    __metadata("design:paramtypes", [typeorm_2.Repository])
], LidMappingStoreService);
//# sourceMappingURL=lid-mapping-store.service.js.map