"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_WORKER_CLOSE_WAIT_MS = void 0;
exports.startedWorker = startedWorker;
exports.closeWorkerIfStarted = closeWorkerIfStarted;
const logger_service_1 = require("../../../common/services/logger.service");
exports.MAX_WORKER_CLOSE_WAIT_MS = 10_000;
const logger = (0, logger_service_1.createLogger)('QueueWorkerShutdown');
function startedWorker(host) {
    try {
        return host.worker;
    }
    catch {
        return undefined;
    }
}
async function closeWorkerIfStarted(host, waitMs) {
    const worker = startedWorker(host);
    if (!worker)
        return;
    const limitMs = Math.min(waitMs, exports.MAX_WORKER_CLOSE_WAIT_MS);
    let timer;
    let failure;
    const outcome = await Promise.race([
        Promise.resolve()
            .then(() => worker.close())
            .then(() => 'resolved', error => {
            failure = error;
            return 'rejected';
        }),
        new Promise(resolve => {
            timer = setTimeout(() => resolve('timeout'), limitMs);
        }),
    ]);
    clearTimeout(timer);
    if (outcome === 'timeout') {
        logger.warn('Queue worker did not close in time; continuing shutdown', { queue: worker.name, waitMs: limitMs });
        worker.close = () => Promise.resolve();
    }
    else if (outcome === 'rejected') {
        logger.warn('Queue worker close failed; continuing shutdown', {
            queue: worker.name,
            error: failure instanceof Error ? failure.message : String(failure),
        });
        worker.close = () => Promise.resolve();
    }
}
//# sourceMappingURL=close-worker.js.map