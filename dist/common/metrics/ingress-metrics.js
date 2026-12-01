"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.incrementIngressDedupBodyMismatches = incrementIngressDedupBodyMismatches;
exports.getIngressDedupBodyMismatchesTotal = getIngressDedupBodyMismatchesTotal;
let bodyMismatchTotal = 0;
function incrementIngressDedupBodyMismatches() {
    bodyMismatchTotal += 1;
}
function getIngressDedupBodyMismatchesTotal() {
    return bodyMismatchTotal;
}
//# sourceMappingURL=ingress-metrics.js.map