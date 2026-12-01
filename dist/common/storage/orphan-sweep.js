"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sweepOrphanedFiles = sweepOrphanedFiles;
const MAX_TRACKED_ORPHANS = 100_000;
async function sweepOrphanedFiles(options) {
    const { storage, prefix, graceMs, now, firstSeenAt, referencedAmong, onDeleteFailed, stopped } = options;
    let removed = 0;
    const stillOrphaned = new Set();
    let chunk = [];
    const flush = async () => {
        if (chunk.length === 0 || stopped?.()) {
            chunk = [];
            return;
        }
        const referenced = await referencedAmong(chunk);
        for (const file of chunk) {
            if (stopped?.())
                break;
            if (referenced.has(file)) {
                firstSeenAt.delete(file);
                continue;
            }
            const known = firstSeenAt.get(file);
            if (known === undefined && firstSeenAt.size >= MAX_TRACKED_ORPHANS)
                continue;
            stillOrphaned.add(file);
            const firstSeen = known ?? now;
            firstSeenAt.set(file, firstSeen);
            if (now - firstSeen < graceMs)
                continue;
            if (stopped?.())
                break;
            try {
                await storage.deleteFile(file);
                firstSeenAt.delete(file);
                stillOrphaned.delete(file);
                removed += 1;
            }
            catch (err) {
                onDeleteFailed(file, err);
            }
        }
        chunk = [];
    };
    if (!stopped?.()) {
        for await (const file of storage.iterateFiles(prefix, { skipUnreadable: true })) {
            if (stopped?.())
                break;
            if (!file.startsWith(prefix))
                continue;
            chunk.push(file);
            if (options.chunkSize !== undefined && chunk.length >= options.chunkSize) {
                await flush();
                if (stopped?.())
                    break;
            }
        }
        if (!stopped?.())
            await flush();
    }
    if (!stopped?.()) {
        for (const key of [...firstSeenAt.keys()]) {
            if (!stillOrphaned.has(key))
                firstSeenAt.delete(key);
        }
    }
    return removed;
}
//# sourceMappingURL=orphan-sweep.js.map