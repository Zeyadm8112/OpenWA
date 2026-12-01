"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SessionRows = exports.KeptRowWrite = exports.LIVE_WRITE_WAIT_MS = exports.STOP_MOVES = void 0;
const typeorm_1 = require("typeorm");
const session_entity_1 = require("./entities/session.entity");
const recovery_queue_1 = require("../../common/utils/recovery-queue");
const shared_connection_1 = require("../../common/utils/shared-connection");
const FIELDS = ['status', 'phone', 'desiredState'];
exports.STOP_MOVES = [
    [null, 'stopped'],
    ['deleting', 'deleting-stopped'],
];
const LOSS = {
    status: {
        message: 'A kept status write of a session was given up; the row keeps the status before it',
        action: 'session_status_write_lost',
    },
    phone: {
        message: "A kept write of a session's phone binding was given up; the row keeps the binding before it",
        action: 'session_phone_write_lost',
    },
    desiredState: {
        message: 'A kept stop record of a session was given up; the row keeps the record before it',
        action: 'session_stop_write_lost',
    },
};
const keyOf = (sessionId, field) => `${sessionId}:${field}`;
exports.LIVE_WRITE_WAIT_MS = 5_000;
const after = (moves, value) => {
    const move = moves.find(([from]) => from === value);
    return move ? move[1] : value;
};
function compose(older, newer) {
    const froms = [...new Set([...older.moves, ...newer.moves].map(([from]) => from))];
    const moves = froms.map((from) => [
        from,
        newer.blind ? newer.moves[0][1] : after(newer.moves, after(older.moves, from)),
    ]);
    return { ...newer, moves, with: older.with || newer.with ? { ...older.with, ...newer.with } : undefined };
}
class KeptRowWrite {
    key;
    sessionId;
    write;
    since;
    rows;
    claim;
    lane = 'session';
    restored = false;
    size;
    constructor(key, sessionId, write, since, rows, claim) {
        this.key = key;
        this.sessionId = sessionId;
        this.write = write;
        this.since = since;
        this.rows = rows;
        this.claim = claim;
        this.size = JSON.stringify(write).length;
    }
    bytes() {
        return this.size;
    }
    ageCapped() {
        return false;
    }
    retry() {
        return this.rows.apply(this);
    }
    lost(reason) {
        this.rows.released(this, reason);
    }
    dropped() {
        this.rows.released(this);
    }
}
exports.KeptRowWrite = KeptRowWrite;
class SessionRows {
    deps;
    known = new Map();
    pending = new Map();
    writing = new Map();
    trying = new Map();
    open = new Map();
    lastBegun = new Map();
    constructor(deps) {
        this.deps = deps;
        deps.queue?.register('session', {
            encode: record => {
                if (!(record instanceof KeptRowWrite))
                    return undefined;
                const { sessionId: s, since: t, write } = record;
                return { s, t, f: write.field, m: write.moves, b: write.blind, w: write.with, n: write.owners };
            },
            decode: (key, value) => this.restore(key, value),
        });
    }
    owners() {
        const node = this.deps.ownership?.nodeId;
        return node === undefined ? undefined : [node];
    }
    begin(sessionId, field) {
        const key = keyOf(sessionId, field);
        this.writing.set(key, (this.writing.get(key) ?? 0) + 1);
        const before = this.open.get(key) ? this.lastBegun.get(key) : undefined;
        const trying = this.trying.get(key);
        this.open.set(key, (this.open.get(key) ?? 0) + 1);
        let release;
        const released = new Promise(resolve => (release = resolve));
        let opened = true;
        const close = () => {
            if (!opened)
                return;
            opened = false;
            release();
            const left = (this.open.get(key) ?? 1) - 1;
            if (left > 0)
                this.open.set(key, left);
            else {
                this.open.delete(key);
                this.lastBegun.delete(key);
            }
        };
        const settled = (before ?? Promise.resolve()).then(() => {
            const timer = setTimeout(close, exports.LIVE_WRITE_WAIT_MS);
            timer.unref();
            return released.then(() => clearTimeout(timer));
        });
        this.lastBegun.set(key, settled);
        let ended = false;
        return {
            wait: before && trying ? Promise.all([before, trying]).then(() => undefined) : (before ?? trying),
            end: () => {
                if (ended)
                    return;
                ended = true;
                close();
                const left = (this.writing.get(key) ?? 1) - 1;
                if (left > 0)
                    this.writing.set(key, left);
                else
                    this.writing.delete(key);
            },
        };
    }
    kept(sessionId, field) {
        return this.deps.queue?.get('session', keyOf(sessionId, field));
    }
    landed(sessionId, field, value, superseded) {
        if (field !== 'desiredState')
            this.remember(sessionId, field, value);
        if (superseded && this.kept(sessionId, field) === superseded)
            this.deps.queue?.settle('session', superseded.key);
    }
    follow(sessionId, write) {
        const kept = this.kept(sessionId, write.field);
        if (!kept)
            return;
        this.deps.queue?.park(kept.key, new KeptRowWrite(kept.key, sessionId, compose(kept.write, write), kept.since, this, kept.claim));
    }
    mark(sessionId) {
        return this.known.get(sessionId)?.writes ?? 0;
    }
    saw(sessionId, row, mark) {
        if (this.mark(sessionId) === mark)
            this.known.set(sessionId, { status: row.status, phone: row.phone, writes: mark });
    }
    keep(sessionId, write, error) {
        const queue = this.deps.queue;
        if (!queue || !(0, recovery_queue_1.isDatabaseUnavailable)(error))
            return false;
        const node = this.deps.ownership?.nodeId;
        const claim = node !== undefined && write.owners?.includes(node) ? this.deps.ownership.captureClaim(sessionId) : undefined;
        if (claim && !claim())
            return false;
        const key = keyOf(sessionId, write.field);
        const kept = queue.get('session', key);
        const prior = kept && (!kept.claim || kept.claim()) ? kept : undefined;
        this.deps.logger.warn('Keeping a session row write the database refused, to write it once it answers', {
            sessionId,
            field: write.field,
            error: error instanceof Error ? error.message : String(error),
            action: 'session_row_write_kept',
        });
        const composed = prior ? compose(prior.write, write) : write;
        queue.park(key, new KeptRowWrite(key, sessionId, composed, Date.now(), this, claim));
        this.note(sessionId, key);
        return true;
    }
    keepSet(sessionId, field, value, error, rest = {}) {
        const held = this.known.get(sessionId)?.[field];
        return held !== undefined && this.keep(sessionId, { field, moves: [[held, value]], blind: true, ...rest }, error);
    }
    keptStop(sessionId) {
        return (this.kept(sessionId, 'desiredState')?.write.moves.some(([from, to]) => from === null && to !== null) === true);
    }
    takeClear(sessionId) {
        const kept = this.kept(sessionId, 'desiredState');
        if (!kept || after(kept.write.moves, 'deleting') !== null)
            return false;
        this.deps.queue?.settle('session', kept.key);
        return true;
    }
    pushNameWritten(sessionId) {
        const kept = this.kept(sessionId, 'phone');
        if (kept?.write.with?.pushName === undefined)
            return;
        this.deps.queue?.park(kept.key, new KeptRowWrite(kept.key, sessionId, { ...kept.write, with: undefined }, kept.since, this, kept.claim));
    }
    forget(sessionId) {
        this.known.delete(sessionId);
    }
    restored(sessionId) {
        const queue = this.deps.queue;
        for (const record of [...(queue?.records('session') ?? [])]) {
            if (record.sessionId === sessionId)
                queue.settle('session', record.key);
        }
    }
    async landKept(sessionId) {
        const queue = this.deps.queue;
        if (!queue)
            return true;
        const kept = () => [...queue.records('session')].filter(record => record.sessionId === sessionId);
        for (const record of kept()) {
            try {
                if (await record.retry())
                    queue.settle('session', record.key);
            }
            catch {
                return false;
            }
        }
        return kept().length === 0;
    }
    keptSessions() {
        return [...this.pending.keys()];
    }
    async landRestored() {
        const queue = this.deps.queue;
        if (!queue)
            return;
        for (const record of [...queue.records('session')]) {
            try {
                if (await record.retry())
                    queue.settle('session', record.key);
            }
            catch (error) {
                if ((0, recovery_queue_1.isDatabaseUnavailable)(error))
                    return;
            }
        }
    }
    async apply(record) {
        if (record.claim && !record.claim())
            return true;
        if ((0, shared_connection_1.sharedConnectionHeld)() || this.writing.has(record.key) || this.deps.queue?.isDrained('session'))
            return false;
        const trying = this.land(record);
        const settled = trying.then(() => undefined, () => undefined);
        this.trying.set(record.key, settled);
        try {
            return await trying;
        }
        finally {
            if (this.trying.get(record.key) === settled)
                this.trying.delete(record.key);
        }
    }
    async land(record) {
        const { sessionId, write } = record;
        const owners = write.owners?.map(nodeId => ({ nodeId: nodeId ?? (0, typeorm_1.IsNull)() })) ?? [{}];
        const { connectedAt, lastActiveAt, pushName } = write.with ?? {};
        const columns = {
            ...(connectedAt !== undefined && { connectedAt: new Date(connectedAt) }),
            ...(lastActiveAt !== undefined && { lastActiveAt: new Date(lastActiveAt) }),
            ...(pushName !== undefined && { pushName }),
        };
        for (const [from, to] of write.moves) {
            const { affected } = await this.deps.repository.update(owners.map(owner => ({ ...owner, id: sessionId, [write.field]: from ?? (0, typeorm_1.IsNull)() })), { ...columns, [write.field]: to });
            if (!affected)
                continue;
            if (write.field !== 'desiredState')
                this.remember(sessionId, write.field, to);
            if (write.field === 'status' && !record.restored)
                this.deps.announce(sessionId, to);
            return true;
        }
        return true;
    }
    released(record, reason) {
        const keys = this.pending.get(record.sessionId);
        keys?.delete(record.key);
        if (keys?.size === 0)
            this.pending.delete(record.sessionId);
        if (!reason)
            return;
        const { message, action } = LOSS[record.write.field];
        this.deps.logger.error(message, undefined, { sessionId: record.sessionId, reason, action });
    }
    note(sessionId, key) {
        const keys = this.pending.get(sessionId) ?? new Set();
        keys.add(key);
        this.pending.set(sessionId, keys);
    }
    remember(sessionId, field, value) {
        const known = this.known.get(sessionId) ?? { writes: 0 };
        this.known.set(sessionId, { ...known, [field]: value, writes: known.writes + 1 });
    }
    restore(key, value) {
        const v = value;
        const moves = Array.isArray(v?.m) && v.m.every(move => Array.isArray(move) && move.length === 2) ? v.m : undefined;
        if (!v || typeof v.s !== 'string' || typeof v.t !== 'number' || !FIELDS.includes(v.f) || !moves)
            return undefined;
        const landing = v.f === 'status'
            ? moves.map(([from, to]) => [
                from,
                session_entity_1.ACTIVE_STATUSES.includes(to) ? session_entity_1.SessionStatus.DISCONNECTED : to,
            ])
            : moves;
        const write = { field: v.f, moves: landing, blind: v.b, with: v.w, owners: v.n };
        const record = new KeptRowWrite(key, v.s, write, v.t, this);
        record.restored = true;
        this.note(v.s, key);
        return record;
    }
}
exports.SessionRows = SessionRows;
//# sourceMappingURL=session-row-park.js.map