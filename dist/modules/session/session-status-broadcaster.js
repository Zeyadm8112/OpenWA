"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SessionStatusBroadcaster = void 0;
const typeorm_1 = require("typeorm");
class SessionStatusBroadcaster {
    lastDispatchedStatus = new Map();
    sessionRepository;
    eventsGateway;
    webhookService;
    logger;
    rows;
    constructor(deps) {
        this.sessionRepository = deps.sessionRepository;
        this.eventsGateway = deps.eventsGateway;
        this.webhookService = deps.webhookService;
        this.logger = deps.logger;
        this.rows = deps.rows;
    }
    async updateStatus(id, status, options) {
        const resolved = typeof options === 'function' ? { canAnnounce: options } : (options ?? {});
        const where = resolved.ownerNodeId !== undefined
            ? resolved.allowUnowned
                ? [
                    { id, nodeId: resolved.ownerNodeId },
                    { id, nodeId: (0, typeorm_1.IsNull)() },
                ]
                : { id, nodeId: resolved.ownerNodeId }
            : id;
        const live = this.rows?.begin(id, 'status');
        if (live?.wait)
            await live.wait;
        const superseded = this.rows?.kept(id, 'status');
        let result;
        try {
            result = await this.sessionRepository.update(where, { status });
        }
        catch (error) {
            const owner = resolved.ownerNodeId;
            const owners = owner === undefined ? undefined : resolved.allowUnowned ? [owner, null] : [owner];
            this.rows?.keepSet(id, 'status', status, error, { owners });
            throw error;
        }
        finally {
            live?.end();
        }
        const updated = result?.affected !== 0;
        if (!updated) {
            this.logger.debug(`Skipped status announcement for ${status} (0 rows updated)`, {
                sessionId: id,
                status,
                action: 'status_update_skipped',
            });
            return false;
        }
        this.rows?.landed(id, 'status', status, superseded);
        this.logger.debug(`Session status updated to ${status}`, {
            sessionId: id,
            status,
            action: 'status_update',
        });
        if (resolved.canAnnounce?.() === false)
            return true;
        this.announce(id, status);
        return true;
    }
    announce(id, status) {
        if (this.lastDispatchedStatus.get(id) !== status) {
            this.lastDispatchedStatus.set(id, status);
            this.eventsGateway.emitSessionStatus(id, status);
            void this.webhookService.dispatch(id, 'session.status', { sessionId: id, status });
        }
    }
    clear(id) {
        this.lastDispatchedStatus.delete(id);
    }
}
exports.SessionStatusBroadcaster = SessionStatusBroadcaster;
//# sourceMappingURL=session-status-broadcaster.js.map