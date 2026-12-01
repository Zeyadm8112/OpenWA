"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RecoveryJournal = void 0;
exports.resolveRecoveryJournalPath = resolveRecoveryJournalPath;
const node_fs_1 = require("node:fs");
const node_crypto_1 = require("node:crypto");
const node_path_1 = require("node:path");
const logger_service_1 = require("../services/logger.service");
const JOURNAL_LANES = [
    'session',
    'send',
    'receive',
    'history',
    'change',
    'purge',
    'dispatch',
    'copy',
    'deletion',
];
const isJournalLine = (line) => {
    const l = line;
    return typeof l === 'object' && l !== null && typeof l.l === 'string' && typeof l.k === 'string';
};
const isKnownLane = (line) => JOURNAL_LANES.includes(line.l);
function resolveRecoveryJournalPath() {
    return process.env.RECOVERY_JOURNAL_PATH || './data/recovery-journal.jsonl';
}
const COMPACT_SLACK = 1024 * 1024;
const WARN_EVERY_MS = 60_000;
class RecoveryJournal {
    path;
    logger = (0, logger_service_1.createLogger)('RecoveryJournal');
    fd;
    live = new Map();
    digests = new Map();
    liveBytes = 0;
    fileBytes = 0;
    restored = new Map();
    snapshots = new Map();
    stale = false;
    warning = { at: -Infinity, held: 0 };
    constructor(path = resolveRecoveryJournalPath()) {
        this.path = path;
        this.load();
    }
    waiting() {
        return [...this.restored.keys()];
    }
    take(lane) {
        const entries = this.restored.get(lane) ?? [];
        this.restored.delete(lane);
        return entries;
    }
    snapshot(lane, entries) {
        this.snapshots.set(lane, entries);
    }
    has(lane, key) {
        return this.live.has(`${lane}\u0000${key}`);
    }
    put(lane, key, value) {
        if (this.stale && !this.empty())
            return false;
        const line = `${JSON.stringify({ l: lane, k: key, v: value })}\n`;
        const id = `${lane}\u0000${key}`;
        const digest = (0, node_crypto_1.createHash)('sha256').update(line).digest('base64');
        if (this.live.has(id) && this.digests.get(id) === digest)
            return true;
        if (!this.write(line))
            return false;
        this.liveBytes += line.length - (this.live.get(id) ?? 0);
        this.live.set(id, line.length);
        this.digests.set(id, digest);
        if (this.fileBytes > 2 * this.liveBytes + COMPACT_SLACK)
            this.compact();
        return true;
    }
    del(lane, key) {
        const id = `${lane}\u0000${key}`;
        const size = this.live.get(id);
        if (size === undefined)
            return;
        this.live.delete(id);
        this.digests.delete(id);
        this.liveBytes -= size;
        if (this.live.size === 0)
            this.empty();
        else
            this.write(`${JSON.stringify({ l: lane, k: key })}\n`);
    }
    count(lane) {
        let count = 0;
        for (const id of this.live.keys())
            if (id.startsWith(`${lane}\u0000`))
                count++;
        return count;
    }
    noteKept(count, what = 'what the database refused') {
        if (count > 0) {
            this.logger.warn(`Keeping ${what} in the recovery journal for the next start`, {
                path: this.path,
                records: count,
                action: 'recovery_journal_kept',
            });
        }
    }
    noteUnclaimed(lane, count) {
        this.logger.error('Records in the recovery journal that nothing can take are lost', undefined, {
            path: this.path,
            lane,
            records: count,
            action: 'recovery_journal_unclaimed',
        });
    }
    close() {
        if (this.fd === undefined)
            return;
        try {
            (0, node_fs_1.closeSync)(this.fd);
        }
        catch {
        }
        this.fd = undefined;
    }
    load() {
        let text;
        try {
            text = (0, node_fs_1.readFileSync)(this.path, 'utf8');
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return;
            this.warn('Could not read the recovery journal: what the last process kept is lost', error);
            this.stale = true;
            return;
        }
        const entries = new Map();
        let skipped = 0;
        for (const raw of text.split('\n')) {
            if (!raw)
                continue;
            let line;
            try {
                line = JSON.parse(raw);
            }
            catch {
                skipped++;
                continue;
            }
            if (!isJournalLine(line)) {
                skipped++;
                continue;
            }
            const id = `${line.l}\u0000${line.k}`;
            if (line.v === undefined)
                entries.delete(id);
            else
                entries.set(id, line);
        }
        if (skipped) {
            this.logger.warn('Skipped lines of the recovery journal that could not be read', {
                path: this.path,
                skipped,
                action: 'recovery_journal_line_skipped',
            });
        }
        const kept = [];
        const unknown = new Map();
        for (const line of entries.values()) {
            if (!isKnownLane(line)) {
                unknown.set(line.l, (unknown.get(line.l) ?? 0) + 1);
                continue;
            }
            kept.push(line);
            const lane = this.restored.get(line.l) ?? [];
            this.restored.set(line.l, lane);
            lane.push([line.k, line.v]);
        }
        for (const [lane, count] of unknown)
            this.noteUnclaimed(lane, count);
        this.rewrite(kept);
        if (kept.length) {
            this.logger.warn('Restoring what the last process kept, from the recovery journal', {
                path: this.path,
                records: kept.length,
                action: 'recovery_journal_restored',
            });
        }
    }
    compact() {
        const lines = [];
        for (const l of JOURNAL_LANES) {
            for (const [k, v] of this.restored.get(l) ?? [])
                lines.push({ l, k, v });
            for (const [k, v] of this.snapshots.get(l)?.() ?? [])
                if (this.has(l, k))
                    lines.push({ l, k, v });
        }
        this.rewrite(lines);
    }
    rewrite(lines) {
        const text = lines.map(line => `${JSON.stringify(line)}\n`).join('');
        const temp = `${this.path}.tmp`;
        try {
            this.close();
            (0, node_fs_1.mkdirSync)((0, node_path_1.dirname)(this.path), { recursive: true });
            const fd = (0, node_fs_1.openSync)(temp, 'w', 0o600);
            try {
                (0, node_fs_1.writeSync)(fd, text);
                (0, node_fs_1.fsyncSync)(fd);
            }
            finally {
                (0, node_fs_1.closeSync)(fd);
            }
            (0, node_fs_1.renameSync)(temp, this.path);
            this.syncDirectory();
        }
        catch (error) {
            this.fail(error);
            return;
        }
        this.live.clear();
        this.digests.clear();
        this.liveBytes = 0;
        for (const line of lines) {
            const size = JSON.stringify(line).length + 1;
            this.live.set(`${line.l}\u0000${line.k}`, size);
            this.liveBytes += size;
        }
        this.fileBytes = text.length;
        this.stale = false;
    }
    syncDirectory() {
        try {
            const dir = (0, node_fs_1.openSync)((0, node_path_1.dirname)(this.path), 'r');
            try {
                (0, node_fs_1.fsyncSync)(dir);
            }
            finally {
                (0, node_fs_1.closeSync)(dir);
            }
        }
        catch {
        }
    }
    write(line) {
        try {
            if (this.fd === undefined) {
                (0, node_fs_1.mkdirSync)((0, node_path_1.dirname)(this.path), { recursive: true });
                this.fd = (0, node_fs_1.openSync)(this.path, 'a', 0o600);
                (0, node_fs_1.chmodSync)(this.path, 0o600);
            }
            (0, node_fs_1.writeSync)(this.fd, line);
            (0, node_fs_1.fsyncSync)(this.fd);
            this.fileBytes += line.length;
            return true;
        }
        catch (error) {
            this.fail(error);
            return false;
        }
    }
    fail(error) {
        this.warn('Could not write the recovery journal: what is kept now is in memory only', error);
        this.live.clear();
        this.digests.clear();
        this.liveBytes = 0;
        this.stale = !this.empty();
    }
    empty() {
        this.close();
        try {
            (0, node_fs_1.mkdirSync)((0, node_path_1.dirname)(this.path), { recursive: true });
            (0, node_fs_1.closeSync)((0, node_fs_1.openSync)(this.path, 'w', 0o600));
        }
        catch (error) {
            this.warn('Could not empty the recovery journal', error);
            return false;
        }
        this.fileBytes = 0;
        this.stale = false;
        return true;
    }
    warn(message, error) {
        const now = Date.now();
        this.warning.held++;
        if (now - this.warning.at < WARN_EVERY_MS)
            return;
        this.logger.error(message, undefined, {
            path: this.path,
            error: error instanceof Error ? error.message : String(error),
            failures: this.warning.held,
            action: 'recovery_journal_write_failed',
        });
        this.warning.at = now;
        this.warning.held = 0;
    }
}
exports.RecoveryJournal = RecoveryJournal;
//# sourceMappingURL=recovery-journal.js.map