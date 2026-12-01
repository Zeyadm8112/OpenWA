"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SEND_CAP_VERBS = exports.SANDBOX_MAX_HELD_CAPS = exports.SANDBOX_MAX_PENDING_CAPS = exports.SANDBOX_MAX_INFLIGHT_CAPS = exports.SANDBOX_LOG_WINDOW_MS = exports.SANDBOX_LOG_MAX_PER_WINDOW = void 0;
exports.SANDBOX_LOG_MAX_PER_WINDOW = 200;
exports.SANDBOX_LOG_WINDOW_MS = 10000;
exports.SANDBOX_MAX_INFLIGHT_CAPS = 32;
exports.SANDBOX_MAX_PENDING_CAPS = exports.SANDBOX_MAX_INFLIGHT_CAPS * 2;
exports.SANDBOX_MAX_HELD_CAPS = 10000;
exports.SEND_CAP_VERBS = new Set([
    'messages.sendText',
    'messages.reply',
    'conversation.send',
]);
//# sourceMappingURL=protocol.js.map