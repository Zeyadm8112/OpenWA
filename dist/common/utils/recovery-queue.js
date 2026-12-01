"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RecoveryQueue = exports.RECOVERY_MAX_AGE_MS = exports.RECOVERY_MAX_RECORDS = exports.RECOVERY_MAX_BYTES = exports.RECOVERY_MAX_RECORD_FAILURES = exports.receivedRowKey = exports.sendRerunKey = void 0;
exports.recoveryQueueOptions = recoveryQueueOptions;
exports.isDatabaseUnavailable = isDatabaseUnavailable;
const db_errors_1 = require("./db-errors");
const LANES = ['session', 'send', 'receive', 'history', 'change', 'purge', 'dispatch'];
const sendRerunKey = (sessionId, waMessageId) => `${sessionId}:${waMessageId}`;
exports.sendRerunKey = sendRerunKey;
const receivedRowKey = (sessionId, waMessageId) => `${sessionId}:${waMessageId}`;
exports.receivedRowKey = receivedRowKey;
exports.RECOVERY_MAX_RECORD_FAILURES = 3;
exports.RECOVERY_MAX_BYTES = 64 * 1024 * 1024;
exports.RECOVERY_MAX_RECORDS = {
    session: 3000,
    send: 1000,
    receive: 2000,
    history: 100,
    change: 1000,
    purge: 1000,
    dispatch: 10_000,
};
exports.RECOVERY_MAX_AGE_MS = 60 * 60 * 1000;
function recoveryQueueOptions(postgres, graceMs) {
    const cap = postgres ? Math.max(1000, Math.min(5000, graceMs / 4)) : 30_000;
    return {
        maxBytes: exports.RECOVERY_MAX_BYTES,
        maxRecords: { ...exports.RECOVERY_MAX_RECORDS },
        maxAgeMs: {
            session: exports.RECOVERY_MAX_AGE_MS,
            send: exports.RECOVERY_MAX_AGE_MS,
            receive: exports.RECOVERY_MAX_AGE_MS,
            history: exports.RECOVERY_MAX_AGE_MS,
            change: exports.RECOVERY_MAX_AGE_MS,
            purge: exports.RECOVERY_MAX_AGE_MS,
            dispatch: exports.RECOVERY_MAX_AGE_MS,
        },
        baseDelayMs: Math.min(1000, cap),
        capDelayMs: cap,
    };
}
const SQLITE_UNAVAILABLE = /^SQLITE_(IOERR|FULL|CANTOPEN|READONLY)/;
const POSTGRES_UNAVAILABLE = /^(25006|53100|53200|58030|08000|08001|08003|08004|08006)$/;
function isDatabaseUnavailable(error) {
    if ((0, db_errors_1.isTransientDbError)(error))
        return true;
    const e = error;
    const code = e?.driverError?.code ?? e?.code;
    return typeof code === 'string' && (SQLITE_UNAVAILABLE.test(code) || POSTGRES_UNAVAILABLE.test(code));
}
class RecoveryQueue {
    options;
    lanes = {
        session: new Map(),
        send: new Map(),
        receive: new Map(),
        history: new Map(),
        change: new Map(),
        purge: new Map(),
        dispatch: new Map(),
    };
    evictable = new Map();
    sizes = new Map();
    bytes = 0;
    failures = new Map();
    now;
    timer;
    running;
    failing = false;
    delayMs;
    stopped = new Set();
    drained = new Set();
    codecs = {};
    waiting = new Set();
    held = false;
    constructor(options) {
        this.options = options;
        this.now = options.now ?? (() => Date.now());
        this.delayMs = options.baseDelayMs;
        for (const lane of options.journal?.waiting() ?? [])
            if (LANES.includes(lane))
                this.waiting.add(lane);
        this.held = this.waiting.size > 0;
    }
    register(lane, codec) {
        this.codecs[lane] = codec;
        const journal = this.options.journal;
        if (!journal)
            return;
        journal.snapshot(lane, () => this.journaled(lane));
        for (const [key, value] of journal.take(lane)) {
            const record = codec.decode(key, value);
            if (!record) {
                journal.del(lane, key);
                continue;
            }
            this.lanes[lane].set(key, record);
            this.measure(key, record);
        }
        this.bound(lane);
        this.waiting.delete(lane);
        this.schedule();
    }
    ready() {
        this.held = false;
        const journal = this.options.journal;
        for (const lane of this.waiting) {
            const entries = journal?.take(lane) ?? [];
            for (const [key] of entries)
                journal?.del(lane, key);
            if (entries.length)
                journal?.noteUnclaimed(lane, entries.length);
        }
        this.waiting.clear();
        this.schedule();
    }
    get size() {
        return LANES.reduce((size, lane) => size + this.lanes[lane].size, 0);
    }
    records(lane) {
        return this.lanes[lane].values();
    }
    get(lane, key) {
        return this.lanes[lane].get(key);
    }
    park(key, record) {
        if (record.ageCapped() && record.bytes() > this.options.maxBytes) {
            this.drop(key, record);
            record.lost('bytes');
            return;
        }
        if (this.stopped.has(record.lane)) {
            const lane = this.lanes[record.lane];
            lane.set(key, record);
            if (this.journal(key, record))
                this.options.journal.noteKept(1);
            else {
                lane.delete(key);
                record.lost('shutdown');
            }
            return;
        }
        const lane = this.lanes[record.lane];
        const was = lane.get(key);
        if (was && was !== record)
            this.forgetSize(was);
        lane.set(key, record);
        this.measure(key, record);
        this.journal(key, record);
        this.bound(record.lane);
        this.schedule();
    }
    remeasure(lane, key) {
        const record = this.lanes[lane].get(key);
        if (!record)
            return;
        this.measure(key, record);
        this.journal(key, record);
        this.bound(lane);
    }
    settle(lane, key) {
        const record = this.lanes[lane].get(key);
        if (record)
            this.release(key, record);
    }
    forget(sessionId) {
        for (const [key, record] of this.entries())
            if (record.sessionId === sessionId)
                this.release(key, record);
    }
    async drain(budgetMs, lanes = LANES) {
        const fresh = lanes.filter(lane => !this.stopped.has(lane));
        for (const lane of fresh)
            this.stopped.add(lane);
        clearTimeout(this.timer);
        this.timer = undefined;
        if (this.entries(fresh).length) {
            let timer;
            await Promise.race([
                (this.running ?? Promise.resolve()).then(() => this.pass(true, fresh)),
                new Promise(resolve => {
                    timer = setTimeout(resolve, budgetMs);
                    timer.unref?.();
                }),
            ]);
            clearTimeout(timer);
        }
        for (const lane of fresh)
            this.drained.add(lane);
        let kept = 0;
        for (const [key, record] of this.entries(fresh)) {
            if (this.options.journal?.has(record.lane, key) === true) {
                this.forgetSize(record);
                kept++;
            }
            else {
                this.drop(key, record);
                record.lost('shutdown');
            }
        }
        this.options.journal?.noteKept(kept);
        this.schedule();
    }
    isDrained(lane) {
        return this.drained.has(lane);
    }
    async flush() {
        if (this.held || this.waiting.size)
            return;
        clearTimeout(this.timer);
        this.timer = undefined;
        while (this.running)
            await this.running;
        this.running = this.pass(false, this.live()).finally(() => {
            this.running = undefined;
            this.schedule();
        });
        await this.running;
    }
    entries(lanes = LANES) {
        return LANES.filter(lane => lanes.includes(lane)).flatMap(lane => [...this.lanes[lane]]);
    }
    live() {
        return LANES.filter(lane => !this.stopped.has(lane));
    }
    kept(key, record) {
        return this.lanes[record.lane].get(key) === record;
    }
    schedule() {
        if (this.held || this.waiting.size || this.timer || this.running || this.entries(this.live()).length === 0)
            return;
        this.timer = setTimeout(() => {
            this.timer = undefined;
            void this.flush();
        }, this.delayMs);
        this.timer.unref?.();
    }
    async pass(final, lanes = this.live()) {
        this.evictAged();
        try {
            if (this.failing && !final) {
                let settled = false;
                for (const entry of this.entries(lanes)) {
                    if (this.kept(...entry) && (await this.step(entry, true))) {
                        settled = true;
                        break;
                    }
                }
                if (!settled)
                    return;
                this.recovered();
            }
            const prepared = [...new Set([...lanes, ...this.live()])];
            for (const entry of this.entries(prepared)) {
                if (entry[1].prepare && this.kept(...entry))
                    await this.step(entry, false);
            }
            for (const entry of this.entries(lanes))
                if (this.kept(...entry))
                    await this.step(entry, true);
            this.recovered();
        }
        catch {
            this.failing = true;
            this.delayMs = Math.min(this.delayMs * 2, this.options.capDelayMs);
        }
    }
    async step([key, record], retry) {
        try {
            if (!retry) {
                await record.prepare?.();
                return false;
            }
            const settled = await record.retry();
            if (!settled) {
                if (this.kept(key, record)) {
                    this.measure(key, record);
                    this.journal(key, record);
                }
                return false;
            }
            this.release(key, record);
            return true;
        }
        catch (error) {
            if (isDatabaseUnavailable(error))
                throw error;
            const failures = (this.failures.get(record) ?? 0) + 1;
            this.failures.set(record, failures);
            if (failures >= exports.RECOVERY_MAX_RECORD_FAILURES && this.kept(key, record)) {
                this.drop(key, record);
                record.lost('failures');
            }
            return false;
        }
    }
    recovered() {
        this.failing = false;
        this.delayMs = this.options.baseDelayMs;
    }
    measure(key, record) {
        if (this.stopped.has(record.lane))
            return;
        const size = record.bytes();
        this.bytes += size - (this.sizes.get(record) ?? 0);
        this.sizes.set(record, size);
        if (!record.ageCapped())
            this.evictable.delete(record);
        else if (!this.evictable.has(record))
            this.evictable.set(record, key);
    }
    forgetSize(record) {
        this.bytes -= this.sizes.get(record) ?? 0;
        this.sizes.delete(record);
        this.evictable.delete(record);
        this.failures.delete(record);
    }
    journal(key, record) {
        const journal = this.options.journal;
        const codec = this.codecs[record.lane];
        if (!journal || !codec)
            return false;
        const value = codec.encode(record);
        if (value !== undefined)
            return journal.put(record.lane, key, value);
        journal.del(record.lane, key);
        return false;
    }
    *journaled(lane) {
        const codec = this.codecs[lane];
        for (const [key, record] of this.lanes[lane]) {
            const value = codec?.encode(record);
            if (value !== undefined)
                yield [key, value];
        }
    }
    drop(key, record, unjournal = true) {
        if (!this.kept(key, record))
            return;
        this.lanes[record.lane].delete(key);
        this.forgetSize(record);
        if (unjournal)
            this.options.journal?.del(record.lane, key);
    }
    release(key, record) {
        if (!this.kept(key, record))
            return;
        this.drop(key, record);
        record.dropped?.();
    }
    bound(lane) {
        const inLane = this.lanes[lane];
        while (!this.stopped.has(lane) && inLane.size > this.options.maxRecords[lane]) {
            const entries = [...inLane.entries()].filter(([, kept]) => kept.pinned?.() !== true);
            const entry = entries.find(([, kept]) => kept.expendable?.() === true) ?? entries[0];
            if (!entry)
                break;
            this.drop(...entry);
            entry[1].lost('count');
        }
        while (this.bytes > this.options.maxBytes && this.evictable.size > 0) {
            const evictable = [...this.evictable.entries()].filter(([kept]) => kept.pinned?.() !== true);
            const [record, key] = evictable.find(([kept]) => kept.expendable?.() === true) ?? evictable[0] ?? [];
            if (!record || key === undefined)
                break;
            this.drop(key, record);
            record.lost('bytes');
        }
    }
    evictAged() {
        const now = this.now();
        for (const [key, record] of this.entries(this.live())) {
            if (record.ageCapped() && now - record.since > this.options.maxAgeMs[record.lane]) {
                this.drop(key, record);
                record.lost('age');
            }
        }
    }
}
exports.RecoveryQueue = RecoveryQueue;
//# sourceMappingURL=recovery-queue.js.map