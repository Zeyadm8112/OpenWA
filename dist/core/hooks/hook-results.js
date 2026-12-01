"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.HOOK_RESULT_ACCEPT = void 0;
exports.isPlainObject = isPlainObject;
exports.isMessagePayload = isMessagePayload;
exports.isWebhookBeforeResult = isWebhookBeforeResult;
function isPlainObject(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return false;
    const proto = Object.getPrototypeOf(value);
    return proto === null || Object.getPrototypeOf(proto) === null;
}
function isMessagePayload(data) {
    if (!isPlainObject(data))
        return false;
    return typeof data.id === 'string' && typeof data.chatId === 'string';
}
function isWebhookBeforeResult(data) {
    return isPlainObject(data) && Object.prototype.hasOwnProperty.call(data, 'payload') && isPlainObject(data.payload);
}
exports.HOOK_RESULT_ACCEPT = {
    'message:received': isMessagePayload,
    'message:sent': isMessagePayload,
    'webhook:before': isWebhookBeforeResult,
};
//# sourceMappingURL=hook-results.js.map