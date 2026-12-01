"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CLAIMABLE_SESSION_ID_MAX_LENGTH = void 0;
exports.sendFailureProvesNothingSent = sendFailureProvesNothingSent;
exports.claimIdempotentSend = claimIdempotentSend;
exports.runClaimedSend = runClaimedSend;
exports.handOverSend = handOverSend;
exports.isHandOverRefusal = isHandOverRefusal;
exports.runIdempotentSend = runIdempotentSend;
const async_hooks_1 = require("async_hooks");
const common_1 = require("@nestjs/common");
const logger_service_1 = require("../../../common/services/logger.service");
const engine_send_failure_1 = require("../../../common/errors/engine-send-failure");
const engine_not_sent_error_1 = require("../../../common/errors/engine-not-sent.error");
const engine_throttled_error_1 = require("../../../common/errors/engine-throttled.error");
const send_idempotency_service_1 = require("./send-idempotency.service");
const logger = (0, logger_service_1.createLogger)('SendIdempotency');
exports.CLAIMABLE_SESSION_ID_MAX_LENGTH = 255;
function sendFailureProvesNothingSent(error) {
    if ((0, engine_not_sent_error_1.provesNothingSent)(error) || error instanceof engine_throttled_error_1.EngineThrottledError)
        return true;
    if ((0, engine_send_failure_1.isEngineSendFailure)(error) || !(error instanceof common_1.HttpException))
        return false;
    const status = error.getStatus();
    const notImplemented = common_1.HttpStatus.NOT_IMPLEMENTED;
    return status < 500 || status === notImplemented;
}
async function claimIdempotentSend(store, { sessionId, key, route, body }) {
    if (sessionId.length > exports.CLAIMABLE_SESSION_ID_MAX_LENGTH)
        return { kind: 'unclaimed' };
    const claim = await store.claim({ sessionId, key, route, requestHash: (0, send_idempotency_service_1.hashSendRequest)(route, body) });
    switch (claim.kind) {
        case 'replay':
            return { kind: 'replay', body: claim.body };
        case 'mismatch':
            throw new common_1.UnprocessableEntityException({
                statusCode: 422,
                error: 'Unprocessable Entity',
                message: 'This Idempotency-Key was already used for a different request. Use a new key.',
                code: 'IDEMPOTENCY_KEY_REUSED',
            });
        case 'in_progress':
            throw new common_1.ConflictException({
                statusCode: 409,
                error: 'Conflict',
                message: 'A request with this Idempotency-Key is still running. Retry after it finishes.',
                code: 'IDEMPOTENCY_KEY_IN_PROGRESS',
            });
        case 'outcome_unknown':
            throw new common_1.ConflictException({
                statusCode: 409,
                error: 'Conflict',
                message: 'An earlier request with this Idempotency-Key failed and the message may have been sent. ' +
                    'Check the chat; to send again, use a new key.',
                code: 'IDEMPOTENCY_OUTCOME_UNKNOWN',
            });
        case 'claimed':
            return { kind: 'claimed', id: claim.id };
    }
}
const handOvers = new async_hooks_1.AsyncLocalStorage();
const handOverRefusals = new WeakSet();
async function runClaimedSend(store, id, send) {
    let handedOver = false;
    const handOver = async () => {
        if (handedOver)
            return;
        await store.handOver(id);
        handedOver = true;
    };
    let body;
    try {
        body = await handOvers.run(handOver, send);
    }
    catch (error) {
        await settle(store, id, sendFailureProvesNothingSent(error) ? 'release' : 'fail');
        throw error;
    }
    await settle(store, id, 'complete', body);
    return body;
}
async function handOverSend() {
    const handOver = handOvers.getStore();
    if (!handOver)
        return;
    try {
        await handOver();
    }
    catch (error) {
        if (error !== null && typeof error === 'object')
            handOverRefusals.add(error);
        throw (0, engine_not_sent_error_1.markNothingSent)(error);
    }
}
function isHandOverRefusal(error) {
    return error !== null && typeof error === 'object' && handOverRefusals.has(error);
}
async function runIdempotentSend(store, request, send) {
    const claim = await claimIdempotentSend(store, request);
    if (claim.kind === 'replay')
        return { replayed: true, body: claim.body };
    if (claim.kind === 'unclaimed')
        return { replayed: false, body: await send() };
    return { replayed: false, body: await runClaimedSend(store, claim.id, send) };
}
async function settle(store, id, outcome, body) {
    try {
        if (outcome === 'complete')
            await store.complete(id, body);
        else if (outcome === 'release')
            await store.release(id);
        else
            await store.markFailed(id);
    }
    catch (error) {
        logger.warn('Could not record the outcome of an idempotent send', {
            claimId: id,
            outcome,
            error: error instanceof Error ? error.message : String(error),
            action: 'send_idempotency_settle_failed',
        });
    }
}
//# sourceMappingURL=run-idempotent-send.js.map