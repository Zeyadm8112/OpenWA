"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.API_KEY_CAPABILITIES = exports.ApiKeyCapability = void 0;
exports.normalizeDeniedCapabilities = normalizeDeniedCapabilities;
exports.apiKeyDeniedCapabilities = apiKeyDeniedCapabilities;
exports.hasUnrecognizedDeniedEntry = hasUnrecognizedDeniedEntry;
exports.enforcedDeniedCapabilities = enforcedDeniedCapabilities;
exports.hasBlockedCapabilities = hasBlockedCapabilities;
exports.isCapabilityDenied = isCapabilityDenied;
exports.eventCapabilities = eventCapabilities;
exports.isEventDenied = isEventDenied;
var ApiKeyCapability;
(function (ApiKeyCapability) {
    ApiKeyCapability["MESSAGES_READ"] = "messages:read";
    ApiKeyCapability["MESSAGES_SEND"] = "messages:send";
    ApiKeyCapability["MESSAGES_EDIT"] = "messages:edit";
    ApiKeyCapability["MESSAGES_DELETE"] = "messages:delete";
    ApiKeyCapability["MESSAGES_MODERATE"] = "messages:moderate";
    ApiKeyCapability["CHATS_READ"] = "chats:read";
    ApiKeyCapability["CHATS_MANAGE"] = "chats:manage";
    ApiKeyCapability["CONTACTS_READ"] = "contacts:read";
    ApiKeyCapability["CONTACTS_WRITE"] = "contacts:write";
    ApiKeyCapability["GROUPS_READ"] = "groups:read";
    ApiKeyCapability["GROUPS_MANAGE"] = "groups:manage";
    ApiKeyCapability["GROUPS_INVITE"] = "groups:invite";
    ApiKeyCapability["SESSIONS_READ"] = "sessions:read";
    ApiKeyCapability["SESSIONS_CREATE"] = "sessions:create";
    ApiKeyCapability["SESSIONS_LIFECYCLE"] = "sessions:lifecycle";
    ApiKeyCapability["SESSIONS_PAIR"] = "sessions:pair";
    ApiKeyCapability["SESSIONS_CONFIG"] = "sessions:config";
    ApiKeyCapability["SESSIONS_PROXY"] = "sessions:proxy";
    ApiKeyCapability["LABELS_READ"] = "labels:read";
    ApiKeyCapability["LABELS_WRITE"] = "labels:write";
    ApiKeyCapability["PROFILE_WRITE"] = "profile:write";
    ApiKeyCapability["CATALOG_READ"] = "catalog:read";
    ApiKeyCapability["CATALOG_SEND"] = "catalog:send";
    ApiKeyCapability["TEMPLATES_READ"] = "templates:read";
    ApiKeyCapability["TEMPLATES_WRITE"] = "templates:write";
    ApiKeyCapability["WEBHOOKS_READ"] = "webhooks:read";
    ApiKeyCapability["WEBHOOKS_WRITE"] = "webhooks:write";
    ApiKeyCapability["AUTOMATION_READ"] = "automation:read";
    ApiKeyCapability["AUTOMATION_WRITE"] = "automation:write";
    ApiKeyCapability["CHANNELS_READ"] = "channels:read";
    ApiKeyCapability["CHANNELS_WRITE"] = "channels:write";
    ApiKeyCapability["STATUS_READ"] = "status:read";
    ApiKeyCapability["STATUS_SEND"] = "status:send";
    ApiKeyCapability["STATUS_DELETE"] = "status:delete";
    ApiKeyCapability["MEDIA_CONVERT"] = "media:convert";
    ApiKeyCapability["CALLS_MANAGE"] = "calls:manage";
    ApiKeyCapability["SEARCH_READ"] = "search:read";
    ApiKeyCapability["EVENTS_READ"] = "events:read";
    ApiKeyCapability["AUDIT_READ"] = "audit:read";
    ApiKeyCapability["STATS_READ"] = "stats:read";
    ApiKeyCapability["SETTINGS_READ"] = "settings:read";
    ApiKeyCapability["INFRA_READ"] = "infra:read";
    ApiKeyCapability["INFRA_WRITE"] = "infra:write";
    ApiKeyCapability["PLUGINS_READ"] = "plugins:read";
    ApiKeyCapability["PLUGINS_WRITE"] = "plugins:write";
    ApiKeyCapability["INTEGRATIONS_MANAGE"] = "integrations:manage";
    ApiKeyCapability["APIKEYS_MANAGE"] = "apikeys:manage";
})(ApiKeyCapability || (exports.ApiKeyCapability = ApiKeyCapability = {}));
exports.API_KEY_CAPABILITIES = Object.values(ApiKeyCapability);
const KNOWN = new Set(exports.API_KEY_CAPABILITIES);
function normalizeDeniedCapabilities(list) {
    if (list == null)
        return null;
    const cleaned = [];
    for (const entry of list) {
        const value = typeof entry === 'string' ? entry.trim() : '';
        if (KNOWN.has(value) && !cleaned.includes(value)) {
            cleaned.push(value);
        }
    }
    return cleaned.length > 0 ? cleaned : null;
}
function apiKeyDeniedCapabilities(apiKey) {
    return normalizeDeniedCapabilities(apiKey?.deniedPermissions) ?? [];
}
function hasUnrecognizedDeniedEntry(apiKey) {
    return (apiKey?.deniedPermissions ?? []).some(entry => {
        const value = typeof entry === 'string' ? entry.trim() : entry;
        return value !== '' && !KNOWN.has(value);
    });
}
function enforcedDeniedCapabilities(apiKey) {
    return hasUnrecognizedDeniedEntry(apiKey) ? [...exports.API_KEY_CAPABILITIES] : apiKeyDeniedCapabilities(apiKey);
}
function hasBlockedCapabilities(apiKey) {
    return hasUnrecognizedDeniedEntry(apiKey) || apiKeyDeniedCapabilities(apiKey).length > 0;
}
function isCapabilityDenied(apiKey, capability) {
    return hasUnrecognizedDeniedEntry(apiKey) || apiKeyDeniedCapabilities(apiKey).includes(capability);
}
function eventCapabilities(event) {
    if (event.startsWith('message.') || event === 'poll.vote' || event === 'event.response') {
        return [ApiKeyCapability.MESSAGES_READ];
    }
    if (event === 'session.qr')
        return [ApiKeyCapability.SESSIONS_PAIR];
    if (event.startsWith('session.'))
        return [ApiKeyCapability.SESSIONS_READ];
    if (event.startsWith('group.'))
        return [ApiKeyCapability.GROUPS_READ];
    if (event.startsWith('call.'))
        return [ApiKeyCapability.CALLS_MANAGE];
    if (event === 'status.received')
        return [ApiKeyCapability.STATUS_READ];
    if (event === 'presence.update')
        return [ApiKeyCapability.CHATS_READ];
    return [];
}
function isEventDenied(apiKey, event) {
    return eventCapabilities(event).some(capability => isCapabilityDenied(apiKey, capability));
}
//# sourceMappingURL=api-key-permissions.js.map