"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EngineNotSentError = void 0;
exports.markNothingSent = markNothingSent;
exports.provesNothingSent = provesNothingSent;
exports.markOutcomeUnknown = markOutcomeUnknown;
exports.hasUnknownOutcome = hasUnknownOutcome;
const engine_transport_error_1 = require("./engine-transport.error");
class EngineNotSentError extends engine_transport_error_1.EngineTransportError {
}
exports.EngineNotSentError = EngineNotSentError;
const raisedBeforeSend = new WeakSet();
function markNothingSent(error) {
    if (error !== null && typeof error === 'object')
        raisedBeforeSend.add(error);
    return error;
}
function provesNothingSent(error) {
    if (hasUnknownOutcome(error))
        return false;
    return (error instanceof EngineNotSentError || (error !== null && typeof error === 'object' && raisedBeforeSend.has(error)));
}
const raisedAfterAttempt = new WeakSet();
function markOutcomeUnknown(error) {
    if (error !== null && typeof error === 'object')
        raisedAfterAttempt.add(error);
    return error;
}
function hasUnknownOutcome(error) {
    return error !== null && typeof error === 'object' && raisedAfterAttempt.has(error);
}
//# sourceMappingURL=engine-not-sent.error.js.map