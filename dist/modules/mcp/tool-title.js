"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.deriveToolTitle = deriveToolTitle;
const NAME_WORD = /[A-Z]+(?![a-z])|[A-Z][a-z0-9]*|[a-z0-9]+/g;
function deriveToolTitle(name) {
    const words = name.match(NAME_WORD) ?? [];
    return words
        .map((word, index) => {
        const acronym = word.length > 1 && word === word.toUpperCase() && /[A-Z]{2}/.test(word);
        if (acronym)
            return word;
        return index === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word.toLowerCase();
    })
        .join(' ');
}
//# sourceMappingURL=tool-title.js.map