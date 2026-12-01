"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WorkerLogLimiter = exports.SANDBOX_LOG_MAX_LINES_PER_WINDOW = void 0;
const perf_hooks_1 = require("perf_hooks");
const protocol_1 = require("./protocol");
exports.SANDBOX_LOG_MAX_LINES_PER_WINDOW = protocol_1.SANDBOX_LOG_MAX_PER_WINDOW - 2;
class WorkerLogLimiter {
    note;
    now;
    windowStart = Number.NEGATIVE_INFINITY;
    count = 0;
    dropped = 0;
    constructor(note, now = () => perf_hooks_1.performance.now()) {
        this.note = note;
        this.now = now;
    }
    admit() {
        const now = this.now();
        if (now - this.windowStart >= protocol_1.SANDBOX_LOG_WINDOW_MS) {
            if (this.dropped > 0)
                this.note(`Dropped ${this.dropped} log messages (log rate limit)`);
            this.windowStart = now;
            this.count = 0;
            this.dropped = 0;
        }
        if (this.count < exports.SANDBOX_LOG_MAX_LINES_PER_WINDOW) {
            this.count++;
            return true;
        }
        if (this.dropped++ === 0) {
            this.note(`Log rate limit reached (${exports.SANDBOX_LOG_MAX_LINES_PER_WINDOW} per ${protocol_1.SANDBOX_LOG_WINDOW_MS / 1000} s): ` +
                'further log messages are dropped until the window ends');
        }
        return false;
    }
}
exports.WorkerLogLimiter = WorkerLogLimiter;
//# sourceMappingURL=worker-log-limiter.js.map