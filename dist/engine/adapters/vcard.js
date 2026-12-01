"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.stripLineBreaks = void 0;
exports.buildVCard = buildVCard;
const stripLineBreaks = (s) => s.replace(/[\r\n]+/g, ' ');
exports.stripLineBreaks = stripLineBreaks;
function buildVCard(contact) {
    const esc = (s) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,');
    const name = (0, exports.stripLineBreaks)(contact.name);
    const number = (0, exports.stripLineBreaks)(contact.number);
    const waid = number.replace(/\D/g, '');
    return [
        'BEGIN:VCARD',
        'VERSION:3.0',
        `FN:${esc(name)}`,
        `TEL;type=CELL;type=VOICE;waid=${waid}:${number}`,
        'END:VCARD',
    ].join('\n');
}
//# sourceMappingURL=vcard.js.map