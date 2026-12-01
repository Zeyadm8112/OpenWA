"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.checkpointOffThread = checkpointOffThread;
const worker_threads_1 = require("worker_threads");
const CHECKPOINT_WORKER = `
const { workerData } = require('worker_threads');
const Database = require(workerData.driver);
const db = new Database(workerData.file, { fileMustExist: true });
db.pragma('wal_checkpoint(PASSIVE)');
db.close();
`;
function checkpointOffThread(file) {
    return new Promise((resolve, reject) => {
        const worker = new worker_threads_1.Worker(CHECKPOINT_WORKER, {
            eval: true,
            workerData: { file, driver: require.resolve('better-sqlite3') },
        });
        worker.once('error', reject);
        worker.once('exit', () => resolve());
    });
}
//# sourceMappingURL=sqlite-checkpoint.js.map