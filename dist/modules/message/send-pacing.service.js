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
exports.SendPacingService = exports.SEND_PACING_LIMITED = void 0;
exports.isPacingLimitedError = isPacingLimitedError;
exports.countsTowardSendBreaker = countsTowardSendBreaker;
exports.sentNothing = sentNothing;
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const typeorm_1 = require("@nestjs/typeorm");
const typeorm_2 = require("typeorm");
const message_entity_1 = require("./entities/message.entity");
const session_entity_1 = require("../session/entities/session.entity");
const message_mutation_guard_1 = require("../session/message-mutation-guard");
const send_pacing_config_1 = require("./send-pacing.config");
const send_pacing_metrics_1 = require("../../common/metrics/send-pacing-metrics");
const logger_service_1 = require("../../common/services/logger.service");
const engine_refused_error_1 = require("../../common/errors/engine-refused.error");
const engine_not_supported_error_1 = require("../../common/errors/engine-not-supported.error");
const engine_throttled_error_1 = require("../../common/errors/engine-throttled.error");
const engine_not_sent_error_1 = require("../../common/errors/engine-not-sent.error");
const engine_page_error_1 = require("../../common/errors/engine-page.error");
const ssrf_guard_1 = require("../../common/security/ssrf-guard");
const jid_candidates_1 = require("../../engine/identity/jid-candidates");
const lid_mapping_store_service_1 = require("../../engine/identity/lid-mapping-store.service");
const wa_id_1 = require("../../engine/identity/wa-id");
const audit_service_1 = require("../audit/audit.service");
const audit_log_entity_1 = require("../audit/entities/audit-log.entity");
exports.SEND_PACING_LIMITED = 'SEND_PACING_LIMITED';
function isPacingLimitedError(error) {
    if (!(error instanceof common_1.HttpException))
        return false;
    const body = error.getResponse();
    return typeof body === 'object' && body !== null && body.code === exports.SEND_PACING_LIMITED;
}
function countsTowardSendBreaker(error) {
    if (error instanceof engine_refused_error_1.EngineRefusedError || error instanceof engine_throttled_error_1.EngineThrottledError)
        return true;
    if (error instanceof ssrf_guard_1.SsrfBlockedError || error instanceof engine_page_error_1.RecipientLookupUnansweredError)
        return false;
    if ((0, engine_not_sent_error_1.provesNothingSent)(error))
        return false;
    if (error instanceof common_1.HttpException) {
        const status = error.getStatus();
        const NOT_IMPLEMENTED = common_1.HttpStatus.NOT_IMPLEMENTED;
        const SERVICE_UNAVAILABLE = common_1.HttpStatus.SERVICE_UNAVAILABLE;
        return !((status >= 400 && status < 500) || status === NOT_IMPLEMENTED || status === SERVICE_UNAVAILABLE);
    }
    return true;
}
function sentNothing(error) {
    if ((0, engine_not_sent_error_1.hasUnknownOutcome)(error))
        return false;
    return (error instanceof ssrf_guard_1.SsrfBlockedError ||
        (0, engine_not_sent_error_1.provesNothingSent)(error) ||
        (error instanceof common_1.HttpException &&
            (error.getStatus() < 500 || error instanceof engine_not_supported_error_1.EngineNotSupportedError || error instanceof engine_throttled_error_1.EngineThrottledError)));
}
const NO_RESERVATION = { coldCount: 0, dayStartMs: 0 };
const ADMISSION_WINDOW_MS = 10_000;
const UNSETTLED_ADMISSION_MAX_MS = 5 * 60_000;
const REFUSAL_AUDIT_WINDOW_MS = 60_000;
const MAX_REFUSAL_KEYS = 1000;
const MAX_RESOLVED_NUMBERS = 1000;
const LOOKUP_CHUNK = 500;
let SendPacingService = class SendPacingService {
    messageRepository;
    sessionRepository;
    configService;
    auditService;
    lidMappingStore;
    logger = (0, logger_service_1.createLogger)('SendPacingService');
    breakers = new Map();
    groupReachoutTally = new Map();
    holds = new Map();
    resolvedNumbers = new Map();
    refusalSamples = new Map();
    constructor(messageRepository, sessionRepository, configService, auditService, lidMappingStore) {
        this.messageRepository = messageRepository;
        this.sessionRepository = sessionRepository;
        this.configService = configService;
        this.auditService = auditService;
        this.lidMappingStore = lidMappingStore;
    }
    async assertSendAllowed(sessionId, chatId, opts = {}) {
        const config = (0, send_pacing_config_1.resolveSendPacingConfig)(this.configService);
        if (!config.enabled)
            return;
        this.assertBreakerClosed(sessionId, config);
        const session = await this.sessionRepository.findOne({ where: { id: sessionId } });
        if (!session)
            return;
        const dayStart = startOfUtcDay(new Date());
        const ageDays = Math.floor((dayStart.getTime() - startOfUtcDay(session.createdAt).getTime()) / DAY_MS);
        const allowance = this.allowanceForAge(config.warmupSchedule, ageDays);
        const dayStartParam = this.toBoundaryParam(dayStart);
        const sentToday = await this.messageRepository.count({
            where: {
                sessionId,
                direction: message_entity_1.MessageDirection.OUTGOING,
                createdAt: typeof dayStartParam === 'string'
                    ? (0, typeorm_2.Raw)(alias => `${alias} >= :dayStart`, { dayStart: dayStartParam })
                    : (0, typeorm_2.MoreThanOrEqual)(dayStart),
            },
        });
        if (startOfUtcDay(new Date()).getTime() !== dayStart.getTime()) {
            return this.assertSendAllowed(sessionId, chatId, opts);
        }
        this.assertUnderDailyCap(sessionId, dayStart, ageDays, allowance, sentToday);
        const cold = await this.readColdReachouts(sessionId, chatId, dayStart, ageDays, config);
        if (startOfUtcDay(new Date()).getTime() !== dayStart.getTime()) {
            return this.assertSendAllowed(sessionId, chatId, opts);
        }
        this.assertUnderDailyCap(sessionId, dayStart, ageDays, allowance, sentToday);
        if (!chatId)
            return;
        const key = coldChatKey(chatId);
        if (cold && !this.heldAdmissions(sessionId, dayStart).some(a => a.cold?.key === key)) {
            this.assertUnderColdCap(sessionId, dayStart, ageDays, cold);
        }
        if (opts.hold !== false) {
            const until = opts.whilePreparing
                ? Infinity
                : Date.now() + (opts.untilSettled ? UNSETTLED_ADMISSION_MAX_MS : ADMISSION_WINDOW_MS);
            const admission = {
                until,
                unsettled: opts.untilSettled === true,
                heldUntil: until,
                sentToday,
                cold: cold ? { key, coldToday: cold.coldToday } : null,
            };
            const hold = this.holds.get(sessionId);
            if (hold?.dayStartMs === dayStart.getTime())
                hold.admissions.push(admission);
            else
                this.holds.set(sessionId, { dayStartMs: dayStart.getTime(), admissions: [admission] });
            let settled = false;
            return (mayHaveSent = false) => {
                if (settled)
                    return;
                settled = true;
                admission.unsettled = false;
                if (mayHaveSent) {
                    admission.until = Date.now() + ADMISSION_WINDOW_MS;
                    return;
                }
                admission.until = admission.heldUntil = 0;
                const admissions = this.holds.get(sessionId)?.admissions;
                const index = admissions?.indexOf(admission) ?? -1;
                if (admissions && index !== -1) {
                    admissions.splice(index, 1);
                    if (admissions.length === 0)
                        this.holds.delete(sessionId);
                }
            };
        }
    }
    chatReachoutsToday(sessionId, dayStart, persisted) {
        const held = this.heldAdmissions(sessionId, dayStart);
        const chats = new Set();
        let count = persisted;
        for (let i = held.length - 1; i >= 0; i--) {
            const cold = held[i].cold;
            if (!cold)
                continue;
            cold.coldToday ??= persisted;
            chats.add(cold.key);
            count = Math.max(count, cold.coldToday + chats.size);
        }
        return count;
    }
    heldAdmissions(sessionId, dayStart) {
        const hold = this.holds.get(sessionId);
        if (!hold)
            return [];
        const now = Date.now();
        if (hold.dayStartMs !== dayStart.getTime()) {
            hold.admissions = hold.admissions.filter(a => a.until === Infinity || (a.unsettled && a.until > now));
            hold.dayStartMs = dayStart.getTime();
            for (const admission of hold.admissions) {
                admission.sentToday = null;
                if (admission.cold)
                    admission.cold.coldToday = null;
            }
        }
        if (!hold.admissions.some(a => a.cold && a.until > now))
            for (const a of hold.admissions)
                a.cold = null;
        for (let i = hold.admissions.length - 1; i >= 0; i--) {
            const a = hold.admissions[i];
            a.heldUntil = Math.max(a.until, hold.admissions[i + 1]?.heldUntil ?? 0);
        }
        if (hold.dayStartMs === dayStart.getTime() && (hold.admissions[0]?.heldUntil ?? 0) > now)
            return hold.admissions;
        this.holds.delete(sessionId);
        return [];
    }
    async assertReachoutAllowed(sessionId, contactIds) {
        const config = (0, send_pacing_config_1.resolveSendPacingConfig)(this.configService);
        if (!config.enabled)
            return NO_RESERVATION;
        this.assertBreakerClosed(sessionId, config);
        if (config.coldSchedule.length === 0 || contactIds.length === 0)
            return NO_RESERVATION;
        const named = new Map();
        for (const id of contactIds.map(wa_id_1.toParticipantWid)) {
            const key = numberKey(this.resolvedNumberOf(sessionId, id));
            if (!named.has(key))
                named.set(key, id);
        }
        const unique = [...named.values()];
        const formsByContact = await this.storedForms(sessionId, unique);
        const knownRows = await this.messageRepository
            .createQueryBuilder('m')
            .select('DISTINCT m.chatId', 'chatId')
            .where('m.sessionId = :sessionId', { sessionId })
            .andWhere('m.chatId IN (:...ids)', { ids: [...new Set([...formsByContact.values()].flat())] })
            .getRawMany();
        const knownIds = new Set(knownRows.map(row => row.chatId));
        const coldCount = unique.filter(id => !formsByContact.get(id).some(v => knownIds.has(v))).length;
        if (coldCount === 0)
            return NO_RESERVATION;
        const session = await this.sessionRepository.findOne({ where: { id: sessionId } });
        if (!session)
            return NO_RESERVATION;
        const dayStart = startOfUtcDay(new Date());
        const ageDays = Math.floor((dayStart.getTime() - startOfUtcDay(session.createdAt).getTime()) / DAY_MS);
        const allowance = this.allowanceForAge(config.coldSchedule, ageDays);
        if (coldCount > allowance) {
            throw new common_1.BadRequestException(`Reaching ${coldCount} new contact(s) exceeds the daily allowance of ${allowance} new ` +
                `conversation(s) for a session ${ageDays} day(s) old; split the request into batches of at most ${allowance}`);
        }
        const coldChats = await this.countColdReachoutsToday(sessionId, dayStart);
        if (startOfUtcDay(new Date()).getTime() !== dayStart.getTime()) {
            return this.assertReachoutAllowed(sessionId, contactIds);
        }
        const groupToday = this.groupReachoutsToday(sessionId, dayStart);
        const usedToday = this.chatReachoutsToday(sessionId, dayStart, coldChats) + groupToday;
        if (usedToday + coldCount <= allowance) {
            this.addGroupReachouts(sessionId, dayStart, coldCount);
            return { coldCount, dayStartMs: dayStart.getTime() };
        }
        const retryAfter = coldChats + groupToday + coldCount <= allowance
            ? secondsUntilLapsed(this.heldAdmissions(sessionId, dayStart)
                .filter(a => a.cold)
                .map(a => a.until))
            : secondsUntilNextUtcDay();
        this.refuse('cold_daily_cap', sessionId, retryAfter, {
            reason: `Reaching ${coldCount} new contact(s) would exceed the daily allowance of ${allowance} ` +
                `new conversation(s) for a session ${ageDays} day(s) old (${usedToday} already used)`,
            allowance,
            coldToday: usedToday,
            coldCount,
        });
    }
    refundGroupReachouts(sessionId, reservation) {
        if (reservation.coldCount <= 0)
            return;
        const tally = this.groupReachoutTally.get(sessionId);
        if (!tally || tally.dayStartMs !== reservation.dayStartMs)
            return;
        tally.count = Math.max(0, tally.count - reservation.coldCount);
    }
    groupReachoutsToday(sessionId, dayStart) {
        const tally = this.groupReachoutTally.get(sessionId);
        return tally && tally.dayStartMs === dayStart.getTime() ? tally.count : 0;
    }
    addGroupReachouts(sessionId, dayStart, n) {
        const dayStartMs = dayStart.getTime();
        const tally = this.groupReachoutTally.get(sessionId);
        if (tally && tally.dayStartMs === dayStartMs)
            tally.count += n;
        else
            this.groupReachoutTally.set(sessionId, { dayStartMs, count: n });
    }
    recordSendFailure(sessionId) {
        const config = (0, send_pacing_config_1.resolveSendPacingConfig)(this.configService);
        if (!config.enabled)
            return;
        const breaker = this.breakerFor(sessionId);
        breaker.consecutiveFailures += 1;
        if (breaker.openedAt === null && breaker.consecutiveFailures >= config.breakerThreshold) {
            breaker.openedAt = Date.now();
            this.logger.warn(`Send breaker tripped after ${breaker.consecutiveFailures} consecutive failures`, {
                sessionId,
                consecutiveFailures: breaker.consecutiveFailures,
                cooldownMs: config.breakerCooldownMs,
                action: 'send_breaker_tripped',
            });
            void this.auditService?.logWarn(audit_log_entity_1.AuditAction.SEND_BREAKER_TRIPPED, {
                sessionId,
                metadata: { consecutiveFailures: breaker.consecutiveFailures, cooldownMs: config.breakerCooldownMs },
                errorMessage: `Send breaker tripped after ${breaker.consecutiveFailures} consecutive send failures`,
            });
        }
    }
    recordSendSuccess(sessionId) {
        const config = (0, send_pacing_config_1.resolveSendPacingConfig)(this.configService);
        if (!config.enabled)
            return;
        const breaker = this.breakers.get(sessionId);
        if (!breaker)
            return;
        this.breakers.delete(sessionId);
    }
    allowanceForAge(schedule, ageDays) {
        const index = Math.min(Math.max(ageDays, 0), schedule.length - 1);
        return schedule[index];
    }
    breakerFor(sessionId) {
        const existing = this.breakers.get(sessionId);
        if (existing)
            return existing;
        const created = { consecutiveFailures: 0, openedAt: null };
        this.breakers.set(sessionId, created);
        return created;
    }
    assertBreakerClosed(sessionId, config) {
        const breaker = this.breakers.get(sessionId);
        if (!breaker?.openedAt)
            return;
        const elapsed = Date.now() - breaker.openedAt;
        if (elapsed >= config.breakerCooldownMs) {
            this.breakers.delete(sessionId);
            return;
        }
        this.refuse('breaker_open', sessionId, Math.ceil((config.breakerCooldownMs - elapsed) / 1000), {
            reason: 'Sends are paused after a run of consecutive send failures',
        });
    }
    assertUnderDailyCap(sessionId, dayStart, ageDays, allowance, persisted) {
        const held = this.heldAdmissions(sessionId, dayStart);
        const sentToday = held.reduce((max, a, i) => {
            a.sentToday ??= persisted;
            return Math.max(max, a.sentToday + held.length - i);
        }, persisted);
        if (sentToday < allowance)
            return;
        const retryAfter = persisted < allowance ? secondsUntilLapsed(held.map(a => a.heldUntil)) : secondsUntilNextUtcDay();
        this.refuse('daily_cap', sessionId, retryAfter, {
            reason: `Daily send allowance of ${allowance} reached for a session ${ageDays} day(s) old`,
            allowance,
            sentToday,
        });
    }
    auditRefusal(sessionId, rule, retryAfterSeconds, message) {
        const now = Date.now();
        const prior = this.refusalSamples.get(sessionId);
        if (prior && now - prior.since < REFUSAL_AUDIT_WINDOW_MS) {
            prior.count += 1;
            return;
        }
        const suppressed = prior?.count ?? 0;
        this.refusalSamples.delete(sessionId);
        this.refusalSamples.set(sessionId, { count: 0, since: now });
        while (this.refusalSamples.size > MAX_REFUSAL_KEYS) {
            const oldest = this.refusalSamples.keys().next().value;
            if (oldest === undefined)
                break;
            this.refusalSamples.delete(oldest);
        }
        void this.auditService?.logWarn(audit_log_entity_1.AuditAction.SEND_PACING_BLOCKED, {
            sessionId,
            metadata: { rule, retryAfterSeconds, suppressed },
            errorMessage: message,
        });
    }
    async readColdReachouts(sessionId, chatId, dayStart, ageDays, config) {
        if (!chatId || config.coldSchedule.length === 0)
            return null;
        const spellings = this.spellingsOf(sessionId, chatId);
        const variants = [...new Set(spellings.flatMap(dialectVariants))];
        const hasHistory = await this.messageRepository.exists({
            where: variants.map(id => ({ sessionId, chatId: id })),
        });
        if (hasHistory)
            return null;
        const directory = this.lidDirectory();
        const forms = await Promise.all(spellings.map(id => (0, jid_candidates_1.resolveJidCandidates)(id, directory)));
        const every = forms
            .flat()
            .flatMap(id => this.spellingsOf(sessionId, id))
            .flatMap(dialectVariants);
        const twins = [...new Set(every)].filter(id => !variants.includes(id));
        if (twins.length > 0 && (await this.messageRepository.exists({ where: { sessionId, chatId: (0, typeorm_2.In)(twins) } }))) {
            return null;
        }
        return {
            allowance: this.allowanceForAge(config.coldSchedule, ageDays),
            coldToday: await this.countColdReachoutsToday(sessionId, dayStart),
        };
    }
    assertUnderColdCap(sessionId, dayStart, ageDays, { allowance, coldToday: persisted }) {
        const groupToday = this.groupReachoutsToday(sessionId, dayStart);
        const coldToday = this.chatReachoutsToday(sessionId, dayStart, persisted) + groupToday;
        if (coldToday < allowance)
            return;
        const retryAfter = persisted + groupToday < allowance
            ? secondsUntilLapsed(this.heldAdmissions(sessionId, dayStart)
                .filter(a => a.cold)
                .map(a => a.until))
            : secondsUntilNextUtcDay();
        this.refuse('cold_daily_cap', sessionId, retryAfter, {
            reason: `Daily allowance of ${allowance} new conversation(s) reached for a session ${ageDays} day(s) old`,
            allowance,
            coldToday,
        });
    }
    toBoundaryParam(date) {
        const dbType = String(this.messageRepository.manager?.connection?.options?.type ?? '');
        if (dbType !== 'sqlite' && dbType !== 'better-sqlite3')
            return date;
        const p2 = (n) => String(n).padStart(2, '0');
        const p3 = (n) => String(n).padStart(3, '0');
        const base = `${date.getUTCFullYear()}-${p2(date.getUTCMonth() + 1)}-${p2(date.getUTCDate())} ` +
            `${p2(date.getUTCHours())}:${p2(date.getUTCMinutes())}:${p2(date.getUTCSeconds())}`;
        const ms = date.getUTCMilliseconds();
        return ms === 0 ? base : `${base}.${p3(ms)}`;
    }
    startedChatsToday(sessionId, dayStart) {
        const dayStartParam = this.toBoundaryParam(dayStart);
        return (this.messageRepository
            .createQueryBuilder('m')
            .select(`DISTINCT REPLACE(m."chatId", '@s.whatsapp.net', '@c.us')`, 'chatId')
            .where('m.sessionId = :sessionId', { sessionId })
            .andWhere('m.direction = :direction', { direction: message_entity_1.MessageDirection.OUTGOING })
            .andWhere('m.createdAt >= :dayStart', { dayStart: dayStartParam })
            .andWhere(`NOT EXISTS (SELECT 1 FROM "messages" p WHERE p."sessionId" = :sessionId AND p."chatId" IN (${DIALECT_PAIR('m')}) AND p."createdAt" < :dayStart)`)
            .andWhere(`NOT EXISTS (SELECT 1 FROM "messages" i WHERE i."sessionId" = :sessionId AND i."chatId" IN (${DIALECT_PAIR('m')}) AND i."direction" = :incoming AND i."createdAt" < (SELECT MIN(o."createdAt") FROM "messages" o WHERE o."sessionId" = :sessionId AND o."chatId" IN (${DIALECT_PAIR('m')}) AND o."direction" = :direction AND o."createdAt" >= :dayStart))`, { incoming: message_entity_1.MessageDirection.INCOMING })
            .getRawMany()
            .then(rows => rows.map(row => row.chatId)));
    }
    async countColdReachoutsToday(sessionId, dayStart) {
        const chats = await this.startedChatsToday(sessionId, dayStart);
        const forms = await this.storedForms(sessionId, chats);
        const twinsOf = new Map();
        for (const chatId of chats) {
            const own = dialectVariants(chatId);
            const twins = forms.get(chatId).filter(id => !own.includes(id));
            twinsOf.set(chatId, twins);
        }
        const older = await this.chatsWithRowsBefore(sessionId, dayStart, [...new Set([...twinsOf.values()].flat())]);
        const started = chats.filter(chatId => !twinsOf.get(chatId).some(id => older.has(id)));
        const wrote = await this.chatsWithIncomingSince(sessionId, dayStart, [
            ...new Set(started.flatMap(chatId => twinsOf.get(chatId))),
        ]);
        const contacts = new Set();
        for (const chatId of started) {
            const twins = twinsOf.get(chatId);
            const phone = forms.get(chatId).find(id => id.endsWith('@c.us')) ?? chatId;
            const contact = numberKey(this.resolvedNumberOf(sessionId, phone));
            if (contacts.has(contact))
                continue;
            if (twins.some(id => wrote.has(id)) && (await this.answeredUnderOtherForm(sessionId, dayStart, chatId, twins)))
                continue;
            contacts.add(contact);
        }
        return contacts.size;
    }
    chatsWithRowsBefore(sessionId, dayStart, chatIds) {
        return this.chatsWith(sessionId, chatIds, 't.createdAt < :dayStart', {
            dayStart: this.toBoundaryParam(dayStart),
        });
    }
    chatsWithIncomingSince(sessionId, dayStart, chatIds) {
        return this.chatsWith(sessionId, chatIds, 't.createdAt >= :dayStart AND t.direction = :incoming', {
            dayStart: this.toBoundaryParam(dayStart),
            incoming: message_entity_1.MessageDirection.INCOMING,
        });
    }
    async chatsWith(sessionId, chatIds, condition, parameters) {
        const found = new Set();
        for (let i = 0; i < chatIds.length; i += LOOKUP_CHUNK) {
            const rows = await this.messageRepository
                .createQueryBuilder('t')
                .select('DISTINCT t.chatId', 'chatId')
                .where('t.sessionId = :sessionId', { sessionId })
                .andWhere('t.chatId IN (:...ids)', { ids: chatIds.slice(i, i + LOOKUP_CHUNK) })
                .andWhere(condition, parameters)
                .getRawMany();
            for (const row of rows)
                found.add(row.chatId);
        }
        return found;
    }
    answeredUnderOtherForm(sessionId, dayStart, chatId, twins) {
        const own = dialectVariants(chatId);
        const dayStartParam = this.toBoundaryParam(dayStart);
        return this.messageRepository
            .createQueryBuilder('t')
            .where('t.sessionId = :sessionId', { sessionId })
            .andWhere('t.chatId IN (:...twins)', { twins })
            .andWhere('t.direction = :incoming', { incoming: message_entity_1.MessageDirection.INCOMING })
            .andWhere(`t."createdAt" < (SELECT MIN(o."createdAt") FROM "messages" o WHERE o."sessionId" = :sessionId AND o."chatId" IN (:...own) AND o."direction" = :direction AND o."createdAt" >= :dayStart)`, { dayStart: dayStartParam, direction: message_entity_1.MessageDirection.OUTGOING, own })
            .getExists();
    }
    lidDirectory() {
        const store = this.lidMappingStore;
        return (store && {
            resolveLid: lid => store.findPhoneForLid(lid),
            lidsForPhone: phone => store.findLidsForPhone(phone),
        });
    }
    async storedForms(sessionId, chatIds) {
        const spelled = new Map(chatIds.map(id => [id, this.spellingsOf(sessionId, id)]));
        const phones = new Set();
        const lids = new Set();
        for (const id of [...spelled.values()].flat()) {
            const { kind, userPart } = (0, wa_id_1.parseWaId)(id);
            if (kind === 'lid')
                lids.add(userPart);
            else if (kind === 'user' || kind === 'unknown')
                phones.add(userPart);
        }
        const store = this.lidMappingStore;
        const lidsByPhone = store && phones.size ? await store.lidsForPhonesPersisted([...phones]) : {};
        const phoneByLid = store && lids.size ? await store.phonesForLidsPersisted([...lids]) : {};
        const directory = {
            resolveLid: lid => phoneByLid[lid],
            lidsForPhone: phone => lidsByPhone[phone] ?? [],
        };
        return new Map(await Promise.all(chatIds.map(async (id) => {
            const forms = await Promise.all(spelled.get(id).map(spelling => (0, jid_candidates_1.resolveJidCandidates)(spelling, directory)));
            const every = forms
                .flat()
                .flatMap(form => this.spellingsOf(sessionId, form))
                .flatMap(dialectVariants);
            return [id, [...new Set(every)]];
        })));
    }
    rememberResolvedNumber(sessionId, writtenChatId, resolvedChatId) {
        const config = (0, send_pacing_config_1.resolveSendPacingConfig)(this.configService);
        if (!config.enabled || config.coldSchedule.length === 0)
            return;
        if (numberKey(writtenChatId) === numberKey(resolvedChatId))
            return;
        const written = phoneId(writtenChatId);
        const resolved = phoneId(resolvedChatId);
        const numbers = this.resolvedNumbers.get(sessionId) ?? new Map();
        this.resolvedNumbers.delete(sessionId);
        this.resolvedNumbers.set(sessionId, numbers);
        if (this.resolvedNumbers.size > MAX_REFUSAL_KEYS) {
            this.resolvedNumbers.delete(this.resolvedNumbers.keys().next().value);
        }
        numbers.delete(written);
        numbers.set(written, resolved);
        if (numbers.size > MAX_RESOLVED_NUMBERS)
            numbers.delete(numbers.keys().next().value);
    }
    resolvedNumberOf(sessionId, chatId) {
        return this.resolvedNumbers.get(sessionId)?.get(phoneId(chatId)) ?? chatId;
    }
    spellingsOf(sessionId, chatId) {
        const numbers = this.resolvedNumbers.get(sessionId);
        if (!numbers)
            return numberSpellings(chatId);
        const id = phoneId(chatId);
        const resolved = numbers.get(id);
        const written = [...numbers].filter(([, to]) => to === id).map(([from]) => from);
        return [...new Set([...numberSpellings(chatId), ...(resolved ? [resolved] : []), ...written])];
    }
    refuse(reason, sessionId, retryAfterSeconds, detail) {
        (0, send_pacing_metrics_1.incrementSendPacingRefusals)(reason);
        this.logger.warn(`Send refused by the pacing governor: ${detail.reason}`, {
            ...detail,
            sessionId,
            rule: reason,
            retryAfterSeconds,
            action: 'send_paced',
        });
        this.auditRefusal(sessionId, reason, retryAfterSeconds, detail.reason);
        throw new common_1.HttpException({
            statusCode: common_1.HttpStatus.TOO_MANY_REQUESTS,
            error: 'Too Many Requests',
            message: detail.reason,
            code: exports.SEND_PACING_LIMITED,
            retryAfterSeconds,
        }, common_1.HttpStatus.TOO_MANY_REQUESTS);
    }
};
exports.SendPacingService = SendPacingService;
exports.SendPacingService = SendPacingService = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, typeorm_1.InjectRepository)(message_entity_1.Message, 'data')),
    __param(1, (0, typeorm_1.InjectRepository)(session_entity_1.Session, 'data')),
    __param(2, (0, common_1.Optional)()),
    __param(3, (0, common_1.Optional)()),
    __param(4, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [typeorm_2.Repository,
        typeorm_2.Repository,
        config_1.ConfigService,
        audit_service_1.AuditService,
        lid_mapping_store_service_1.LidMappingStoreService])
], SendPacingService);
const DAY_MS = 86_400_000;
const DIALECT_PAIR = (alias) => `REPLACE(${alias}."chatId", '@s.whatsapp.net', '@c.us'), REPLACE(${alias}."chatId", '@c.us', '@s.whatsapp.net')`;
function numberSpellings(chatId) {
    const { kind, userPart: number } = (0, wa_id_1.parseWaId)(chatId);
    if (kind !== 'user' || !/^\d+$/.test(number))
        return [chatId];
    const others = (0, message_mutation_guard_1.phoneSpellings)(number).filter(spelling => spelling !== number);
    return [chatId, ...others.map(spelling => `${spelling}@c.us`)];
}
function phoneId(chatId) {
    const { kind, userPart: number } = (0, wa_id_1.parseWaId)(chatId);
    return kind === 'user' ? `${number}@c.us` : chatId;
}
function numberKey(chatId) {
    const { kind, userPart: number } = (0, wa_id_1.parseWaId)(chatId);
    return kind === 'user' && /^\d+$/.test(number) ? (0, message_mutation_guard_1.phoneKey)(number) : chatId;
}
function coldChatKey(chatId) {
    return chatId.replace('@s.whatsapp.net', '@c.us');
}
function dialectVariants(chatId) {
    const lower = chatId.toLowerCase();
    if (lower.endsWith('@c.us')) {
        return [chatId, chatId.slice(0, chatId.length - '@c.us'.length) + '@s.whatsapp.net'];
    }
    if (lower.endsWith('@s.whatsapp.net')) {
        return [chatId, chatId.slice(0, chatId.length - '@s.whatsapp.net'.length) + '@c.us'];
    }
    if (/^\d{5,}$/.test(chatId.trim())) {
        const digits = chatId.trim();
        return [digits, `${digits}@c.us`, `${digits}@s.whatsapp.net`];
    }
    return [chatId];
}
function startOfUtcDay(at) {
    return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
}
function secondsUntilLapsed(holdEnds) {
    const now = Date.now();
    const last = holdEnds.reduce((max, end) => Math.max(max, Math.min(end, now + ADMISSION_WINDOW_MS)), now);
    return Math.max(1, Math.ceil((last - now) / 1000));
}
function secondsUntilNextUtcDay() {
    const now = Date.now();
    return Math.max(1, Math.ceil((startOfUtcDay(new Date(now)).getTime() + DAY_MS - now) / 1000));
}
//# sourceMappingURL=send-pacing.service.js.map