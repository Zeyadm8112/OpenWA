"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.jobHoldKey = void 0;
const jobHoldKey = (queue, deliveryId) => queue.toKey(`held:${deliveryId}`);
exports.jobHoldKey = jobHoldKey;
//# sourceMappingURL=job-hold.js.map