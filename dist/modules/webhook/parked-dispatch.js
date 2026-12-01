"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ParkedDispatch = void 0;
class ParkedDispatch {
    key;
    sessionId;
    event;
    data;
    occurrenceId;
    engineRef;
    only;
    since;
    steps;
    lane = 'dispatch';
    size = 0;
    constructor(key, sessionId, event, data, occurrenceId, engineRef, only, since, steps) {
        this.key = key;
        this.sessionId = sessionId;
        this.event = event;
        this.data = data;
        this.occurrenceId = occurrenceId;
        this.engineRef = engineRef;
        this.only = only;
        this.since = since;
        this.steps = steps;
        this.measure();
    }
    bytes() {
        return this.size;
    }
    measure() {
        this.size = this.event.length + JSON.stringify(this.data).length;
    }
    ageCapped() {
        return this.event !== 'message.revoked';
    }
    async retry() {
        await this.steps.dispatch(this);
        return true;
    }
    lost(reason) {
        this.steps.released(this, reason);
    }
    dropped() {
        this.steps.released(this);
    }
}
exports.ParkedDispatch = ParkedDispatch;
//# sourceMappingURL=parked-dispatch.js.map