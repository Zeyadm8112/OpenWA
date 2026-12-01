"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BODY_WIDTH_MESSAGES = exports.MAX_BODY_ENTRIES = exports.MAX_BODY_OBJECT_KEYS = exports.MAX_BODY_ARRAY_LENGTH = void 0;
exports.exceededBodyWidth = exceededBodyWidth;
exports.MAX_BODY_ARRAY_LENGTH = 10_000;
exports.MAX_BODY_OBJECT_KEYS = 1_000;
exports.MAX_BODY_ENTRIES = 250_000;
exports.BODY_WIDTH_MESSAGES = {
    array: `Request body must not hold an array of more than ${exports.MAX_BODY_ARRAY_LENGTH} items`,
    object: `Request body must not hold an object of more than ${exports.MAX_BODY_OBJECT_KEYS} keys`,
    total: `Request body must not hold more than ${exports.MAX_BODY_ENTRIES} array items and object keys in all`,
};
function exceededBodyWidth(value, limits = {}) {
    const maxArrayLength = limits.maxArrayLength ?? exports.MAX_BODY_ARRAY_LENGTH;
    const maxObjectKeys = limits.maxObjectKeys ?? exports.MAX_BODY_OBJECT_KEYS;
    const maxEntries = limits.maxEntries ?? exports.MAX_BODY_ENTRIES;
    let entries = 0;
    const walk = (node) => {
        if (typeof node !== 'object' || node === null)
            return undefined;
        if (Array.isArray(node)) {
            if (node.length > maxArrayLength)
                return 'array';
            entries += node.length;
            if (entries > maxEntries)
                return 'total';
            for (const child of node) {
                const exceeded = walk(child);
                if (exceeded)
                    return exceeded;
            }
            return undefined;
        }
        const keys = Object.keys(node);
        if (keys.length > maxObjectKeys)
            return 'object';
        entries += keys.length;
        if (entries > maxEntries)
            return 'total';
        for (const key of keys) {
            const exceeded = walk(node[key]);
            if (exceeded)
                return exceeded;
        }
        return undefined;
    };
    return walk(value);
}
//# sourceMappingURL=body-width.js.map