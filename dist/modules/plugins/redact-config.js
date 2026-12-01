"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SECRET_SENTINEL = void 0;
exports.redactSecretConfig = redactSecretConfig;
exports.restoreSecretConfig = restoreSecretConfig;
const common_1 = require("@nestjs/common");
exports.SECRET_SENTINEL = '***';
const isMeaningful = (v) => v !== undefined && v !== null && v !== '';
const isPlainObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
function redactValue(value, field, maskAbsent = false) {
    if (field.secret && (maskAbsent || isMeaningful(value)))
        return exports.SECRET_SENTINEL;
    if (field.type === 'object' && field.properties && isPlainObject(value)) {
        return redactObject(value, field.properties, maskAbsent);
    }
    if (field.type === 'array' && field.items && Array.isArray(value)) {
        return value.map(item => redactValue(item, field.items, maskAbsent));
    }
    return value;
}
function redactObject(config, properties, maskAbsent = false) {
    const out = { ...config };
    for (const [key, field] of Object.entries(properties)) {
        if (key in out || (maskAbsent && field.secret))
            out[key] = redactValue(out[key], field, maskAbsent);
    }
    return out;
}
function redactSecretConfig(config, schema) {
    const out = { ...(config ?? {}) };
    if (!schema?.properties) {
        for (const key of Object.keys(out)) {
            if (isMeaningful(out[key]))
                out[key] = exports.SECRET_SENTINEL;
        }
        return out;
    }
    return redactObject(out, schema.properties);
}
function stableStringify(v) {
    if (Array.isArray(v))
        return '[' + v.map(stableStringify).join(',') + ']';
    if (isPlainObject(v)) {
        return ('{' +
            Object.keys(v)
                .sort()
                .map(k => JSON.stringify(k) + ':' + stableStringify(v[k]))
                .join(',') +
            '}');
    }
    return JSON.stringify(v) ?? 'null';
}
function elementSignature(value, field) {
    return stableStringify(redactValue(value, field));
}
function contentSignature(value, field) {
    return stableStringify(redactValue(value, field, true));
}
function groupBy(rows, key) {
    const groups = new Map();
    for (const row of rows) {
        const k = key(row);
        const group = groups.get(k);
        if (group)
            group.push(row);
        else
            groups.set(k, [row]);
    }
    return groups;
}
function restoreValue(incoming, existing, field) {
    if (field.secret) {
        if (incoming === null)
            return { keep: false };
        if (incoming === exports.SECRET_SENTINEL || !isMeaningful(incoming)) {
            return isMeaningful(existing) ? { keep: true, value: existing } : { keep: false };
        }
        return { keep: true, value: incoming };
    }
    if (field.type === 'object' && field.properties && isPlainObject(incoming)) {
        return {
            keep: true,
            value: restoreObject(incoming, isPlainObject(existing) ? existing : undefined, field.properties),
        };
    }
    if (field.type === 'array' && field.items && Array.isArray(incoming)) {
        const itemField = field.items;
        const existingArr = Array.isArray(existing) ? existing : [];
        const bySig = groupBy(existingArr, ex => elementSignature(ex, itemField));
        const byContent = groupBy(existingArr, ex => contentSignature(ex, itemField));
        const sameLength = incoming.length === existingArr.length;
        const sigs = incoming.map(item => elementSignature(item, itemField));
        const shifted = sameLength &&
            incoming.some((item, i) => {
                const group = bySig.get(sigs[i]) ?? byContent.get(contentSignature(item, itemField));
                return group !== undefined && !group.includes(existingArr[i]);
            });
        const masked = incoming.map((item) => stableStringify(restoreValue(item, undefined, itemField)) !== stableStringify({ keep: true, value: item }));
        const inCount = new Map();
        sigs.forEach((s, i) => {
            if (masked[i])
                inCount.set(s, (inCount.get(s) ?? 0) + 1);
        });
        const owner = new Map();
        sigs.forEach((s, i) => {
            const group = bySig.get(s);
            if (masked[i] && group?.length === 1 && (!owner.has(s) || group[0] === existingArr[i]))
                owner.set(s, i);
        });
        const seen = new Map();
        return {
            keep: true,
            value: incoming
                .map((item, i) => {
                const s = sigs[i];
                const group = bySig.get(s) ?? [];
                const storedCount = group.length;
                const k = seen.get(s) ?? 0;
                if (masked[i])
                    seen.set(s, k + 1);
                if (!sameLength && storedCount > 1 && (inCount.get(s) ?? 0) < storedCount) {
                    const unbound = restoreValue(item, undefined, itemField);
                    if (stableStringify(unbound) !== stableStringify(restoreValue(item, group[0], itemField))) {
                        throw new common_1.BadRequestException('This change to a list of masked secrets cannot be matched to the stored values; re-enter the remaining secret values');
                    }
                    return unbound;
                }
                const twin = existingArr[i];
                const ownTwin = group.includes(twin) ? twin : undefined;
                let match;
                if (storedCount === 1)
                    match = masked[i] && owner.get(s) !== i ? undefined : group[0];
                else if (inCount.get(s) === storedCount)
                    match = group[k];
                else if (sameLength)
                    match = shifted ? undefined : storedCount === 0 ? twin : ownTwin;
                else
                    match = ownTwin;
                return restoreValue(item, match, itemField);
            })
                .filter(r => r.keep)
                .map(r => r.value),
        };
    }
    return { keep: true, value: incoming };
}
function restoreObject(incoming, existing, properties, mergedOverStored = false) {
    const out = { ...incoming };
    for (const [key, field] of Object.entries(properties)) {
        if (!(key in out))
            continue;
        if (field.secret && out[key] === null) {
            if (!mergedOverStored || !isMeaningful(existing?.[key]))
                delete out[key];
            continue;
        }
        const r = restoreValue(out[key], existing?.[key], field);
        if (r.keep)
            out[key] = r.value;
        else
            delete out[key];
    }
    return out;
}
function restoreSecretConfig(incoming, existing, schema, options = {}) {
    if (!schema?.properties) {
        const out = { ...incoming };
        const ex = existing ?? {};
        for (const key of Object.keys(out)) {
            if (out[key] !== exports.SECRET_SENTINEL)
                continue;
            if (isMeaningful(ex[key]))
                out[key] = ex[key];
            else
                delete out[key];
        }
        return out;
    }
    return restoreObject(incoming, existing, schema.properties, options.mergedOverStored);
}
//# sourceMappingURL=redact-config.js.map