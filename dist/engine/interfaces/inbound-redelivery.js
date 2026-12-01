"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.handsBackInbound = void 0;
const handsBackInbound = (engine) => typeof engine?.redeliverInbound === 'function';
exports.handsBackInbound = handsBackInbound;
//# sourceMappingURL=inbound-redelivery.js.map