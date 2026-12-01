"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.containsNul = exports.NoNulCharacter = void 0;
const class_validator_1 = require("class-validator");
const NoNulCharacter = () => (0, class_validator_1.NotContains)('\u0000', { message: '$property must not contain a NUL character' });
exports.NoNulCharacter = NoNulCharacter;
const containsNul = (value) => {
    if (typeof value === 'string')
        return value.includes('\u0000');
    if (typeof value !== 'object' || value === null)
        return false;
    if (Array.isArray(value))
        return value.some(exports.containsNul);
    return Object.keys(value).some(key => key.includes('\u0000')) || Object.values(value).some(exports.containsNul);
};
exports.containsNul = containsNul;
//# sourceMappingURL=no-nul-character.js.map