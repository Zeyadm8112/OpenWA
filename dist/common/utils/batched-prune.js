"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PRUNE_PAUSE_MS_SQLITE = exports.PRUNE_READ_AHEAD_POSTGRES = exports.PRUNE_BATCH_SIZE = void 0;
exports.pruneInBatches = pruneInBatches;
const promises_1 = require("timers/promises");
exports.PRUNE_BATCH_SIZE = 500;
exports.PRUNE_READ_AHEAD_POSTGRES = 20;
exports.PRUNE_PAUSE_MS_SQLITE = 5;
async function pruneInBatches(options) {
    const { repository, where, order, clear, stopped } = options;
    const maxRows = options.maxRows ?? Number.POSITIVE_INFINITY;
    const postgres = repository.manager.connection.options.type === 'postgres';
    const window = postgres ? exports.PRUNE_BATCH_SIZE * exports.PRUNE_READ_AHEAD_POSTGRES : exports.PRUNE_BATCH_SIZE;
    let handled = 0;
    while (handled < maxRows && !stopped?.()) {
        const take = Math.min(window, maxRows - handled);
        const rows = await repository.find({ select: { id: true }, where, order, take });
        for (let from = 0; from < rows.length; from += exports.PRUNE_BATCH_SIZE) {
            if (stopped?.())
                return handled;
            const ids = rows.slice(from, from + exports.PRUNE_BATCH_SIZE).map(row => row.id);
            const result = clear ? await repository.update(ids, clear) : await repository.delete(ids);
            handled += result.affected ?? 0;
            if (from + exports.PRUNE_BATCH_SIZE < rows.length || rows.length === take) {
                await (postgres ? (0, promises_1.setImmediate)() : (0, promises_1.setTimeout)(exports.PRUNE_PAUSE_MS_SQLITE));
            }
        }
        if (rows.length < take)
            break;
    }
    return handled;
}
//# sourceMappingURL=batched-prune.js.map