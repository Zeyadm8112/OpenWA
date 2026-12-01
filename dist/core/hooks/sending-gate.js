"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.cloneGateInput = cloneGateInput;
exports.sanitizeGateInputObject = sanitizeGateInputObject;
exports.capturePinnedRouting = capturePinnedRouting;
exports.applyPinnedRouting = applyPinnedRouting;
exports.normalizeSendingEnvelope = normalizeSendingEnvelope;
exports.buildSendingExecuteOptions = buildSendingExecuteOptions;
exports.applySendingGate = applySendingGate;
const common_1 = require("@nestjs/common");
const hook_manager_service_1 = require("./hook-manager.service");
const logger_service_1 = require("../../common/services/logger.service");
const engine_not_sent_error_1 = require("../../common/errors/engine-not-sent.error");
const logger = (0, logger_service_1.createLogger)('SendingGate');
const PINNED_ROUTING_FIELDS = ['chatId', 'toChatId', 'fromChatId', 'quotedMessageId', 'messageId'];
const PROTOTYPE_POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_SANITIZE_DEPTH = 64;
function isPlainObject(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return false;
    const proto = Object.getPrototypeOf(value);
    return proto === null || Object.getPrototypeOf(proto) === null;
}
function isRecordObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function cloneGateInput(input) {
    return (0, hook_manager_service_1.cloneHookData)(input);
}
function sanitizeNestedValue(value, seen, depth) {
    if (value === null || typeof value !== 'object') {
        return value;
    }
    if (seen.has(value)) {
        return seen.get(value);
    }
    if (depth >= MAX_SANITIZE_DEPTH) {
        throw new common_1.BadRequestException('Outbound message blocked: plugin hook payload exceeds maximum nesting depth');
    }
    if (Array.isArray(value)) {
        const cleanArray = [];
        seen.set(value, cleanArray);
        for (const item of value) {
            cleanArray.push(sanitizeNestedValue(item, seen, depth + 1));
        }
        return cleanArray;
    }
    if (!isPlainObject(value)) {
        return value;
    }
    const cleanObject = {};
    seen.set(value, cleanObject);
    for (const [key, entry] of Object.entries(value)) {
        if (!PROTOTYPE_POLLUTION_KEYS.has(key)) {
            cleanObject[key] = sanitizeNestedValue(entry, seen, depth + 1);
        }
    }
    return cleanObject;
}
function sanitizeGateInputObject(raw) {
    const seen = new WeakMap();
    const clean = {};
    seen.set(raw, clean);
    for (const [key, value] of Object.entries(raw)) {
        if (!PROTOTYPE_POLLUTION_KEYS.has(key)) {
            clean[key] = sanitizeNestedValue(value, seen, 1);
        }
    }
    return clean;
}
function capturePinnedRouting(input) {
    const original = input;
    const fields = PINNED_ROUTING_FIELDS.map(field => ({
        field,
        present: Object.hasOwn(original, field) && original[field] !== undefined,
        value: original[field],
    }));
    let optionsRecipients = { present: false, value: undefined };
    if (Object.hasOwn(original, 'options') && isRecordObject(original.options)) {
        const origOptions = original.options;
        if (Object.hasOwn(origOptions, 'recipients') && origOptions.recipients !== undefined) {
            optionsRecipients = {
                present: true,
                value: (0, hook_manager_service_1.cloneHookData)(origOptions.recipients),
            };
        }
    }
    return { fields, optionsRecipients };
}
function applyPinnedRouting(raw, snapshot) {
    const gated = sanitizeGateInputObject(raw);
    for (const { field, present, value } of snapshot.fields) {
        if (present) {
            gated[field] = value;
        }
        else {
            delete gated[field];
        }
    }
    if (Object.hasOwn(gated, 'options') && isRecordObject(gated.options)) {
        const gatedOptions = sanitizeGateInputObject(gated.options);
        if (snapshot.optionsRecipients.present) {
            gatedOptions.recipients = (0, hook_manager_service_1.cloneHookData)(snapshot.optionsRecipients.value);
        }
        else {
            delete gatedOptions.recipients;
        }
        gated.options = gatedOptions;
    }
    else if (snapshot.optionsRecipients.present) {
        gated.options = { recipients: (0, hook_manager_service_1.cloneHookData)(snapshot.optionsRecipients.value) };
    }
    return gated;
}
function normalizeSendingEnvelope(envelope, snapshot) {
    if (typeof envelope !== 'object' || envelope === null || Array.isArray(envelope) || !('input' in envelope)) {
        return envelope;
    }
    const record = envelope;
    if (typeof record.input !== 'object' || record.input === null || Array.isArray(record.input)) {
        return envelope;
    }
    return {
        ...record,
        input: applyPinnedRouting(record.input, snapshot),
    };
}
function buildSendingExecuteOptions(sessionId, source, snapshot) {
    const options = { sessionId, source };
    Object.defineProperties(options, {
        isolateData: { value: true, enumerable: false },
        normalizeData: {
            value: (data) => normalizeSendingEnvelope(data, snapshot),
            enumerable: false,
        },
    });
    return options;
}
async function applySendingGate(hookManager, sessionId, type, input, source) {
    const pinnedRouting = capturePinnedRouting(input);
    let gateOutcome;
    try {
        gateOutcome = await hookManager.execute('message:sending', { sessionId, input: cloneGateInput(input), type }, buildSendingExecuteOptions(sessionId, source, pinnedRouting));
    }
    catch (error) {
        if (error instanceof hook_manager_service_1.HookExecutionError) {
            logger.warn('Outbound send blocked: pre-egress message:sending hook failed in fail-closed mode', {
                pluginId: error.pluginId,
                event: error.event,
                sessionId,
                source,
                type,
                error: error.message,
            });
            throw (0, engine_not_sent_error_1.markNothingSent)(new common_1.ServiceUnavailableException('Message sending temporarily blocked: a required pre-send plugin hook failed'));
        }
        throw error;
    }
    const { continue: shouldContinue, data: hookData } = gateOutcome;
    if (!shouldContinue) {
        throw new common_1.BadRequestException('Message sending blocked by plugin');
    }
    if (hookData === undefined) {
        return input;
    }
    const envelope = hookData;
    if (typeof envelope !== 'object' ||
        envelope === null ||
        Array.isArray(envelope) ||
        typeof envelope.input !== 'object' ||
        envelope.input === null ||
        Array.isArray(envelope.input)) {
        logger.warn('A message:sending handler returned a payload without a usable `input`; refusing the send', {
            sessionId,
            source,
            type,
            received: hookData === null ? 'null' : typeof hookData,
        });
        throw new common_1.BadRequestException('A message:sending handler returned a payload without a usable `input`; the send was refused rather than sent unmoderated');
    }
    return applyPinnedRouting(envelope.input, pinnedRouting);
}
//# sourceMappingURL=sending-gate.js.map