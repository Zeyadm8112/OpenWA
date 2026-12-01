"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.HTTP_REQUEST_METRICS_CLAIMED = void 0;
exports.claimHttpRequestMetrics = claimHttpRequestMetrics;
exports.markDroppedResponse = markDroppedResponse;
exports.unfinishedResponseStatus = unfinishedResponseStatus;
exports.requestMetricsBoundaryMiddleware = requestMetricsBoundaryMiddleware;
const request_metrics_1 = require("../metrics/request-metrics");
const SKIPPED_PREFIXES = ['/api/health', '/api/metrics'];
const SKIPPED_MOUNTS = ['/api/admin/queues'];
exports.HTTP_REQUEST_METRICS_CLAIMED = Symbol('openwa.httpRequestMetricsClaimed');
function claimHttpRequestMetrics(req) {
    req[exports.HTTP_REQUEST_METRICS_CLAIMED] = true;
}
const CLIENT_CLOSED_REQUEST = 499;
const HTTP_DROPPED_STATUS = Symbol('openwa.httpDroppedStatus');
function markDroppedResponse(res, status) {
    if (!res.headersSent)
        res[HTTP_DROPPED_STATUS] = status;
}
function unfinishedResponseStatus(res) {
    const dropped = res[HTTP_DROPPED_STATUS];
    if (dropped !== undefined)
        return dropped;
    return res.headersSent ? res.statusCode : CLIENT_CLOSED_REQUEST;
}
function requestMetricsBoundaryMiddleware(req, res, next) {
    const start = process.hrtime.bigint();
    let finished = false;
    const record = () => {
        const request = req;
        if (request[exports.HTTP_REQUEST_METRICS_CLAIMED])
            return;
        request[exports.HTTP_REQUEST_METRICS_CLAIMED] = true;
        const path = (req.originalUrl ?? '').split('?')[0];
        if (SKIPPED_MOUNTS.some(mount => path === mount || path.startsWith(`${mount}/`)))
            return;
        const routePath = req.route?.path;
        const route = typeof routePath === 'string' ? routePath : '(unmatched)';
        if (SKIPPED_PREFIXES.some(prefix => route.startsWith(prefix)))
            return;
        const seconds = Number(process.hrtime.bigint() - start) / 1e9;
        const status = finished ? (res.statusCode ?? 200) : unfinishedResponseStatus(res);
        (0, request_metrics_1.recordHttpRequest)((req.method ?? 'UNKNOWN').toUpperCase(), route, status, seconds);
    };
    res.on('finish', () => {
        finished = true;
        record();
    });
    res.on('close', record);
    next();
}
//# sourceMappingURL=request-metrics.middleware.js.map