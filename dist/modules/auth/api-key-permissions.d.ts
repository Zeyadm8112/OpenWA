import type { ApiKey } from './entities/api-key.entity';
export declare enum ApiKeyCapability {
    MESSAGES_READ = "messages:read",
    MESSAGES_SEND = "messages:send",
    MESSAGES_EDIT = "messages:edit",
    MESSAGES_DELETE = "messages:delete",
    MESSAGES_MODERATE = "messages:moderate",
    CHATS_READ = "chats:read",
    CHATS_MANAGE = "chats:manage",
    CONTACTS_READ = "contacts:read",
    CONTACTS_WRITE = "contacts:write",
    GROUPS_READ = "groups:read",
    GROUPS_MANAGE = "groups:manage",
    GROUPS_INVITE = "groups:invite",
    SESSIONS_READ = "sessions:read",
    SESSIONS_CREATE = "sessions:create",
    SESSIONS_LIFECYCLE = "sessions:lifecycle",
    SESSIONS_PAIR = "sessions:pair",
    SESSIONS_CONFIG = "sessions:config",
    SESSIONS_PROXY = "sessions:proxy",
    LABELS_READ = "labels:read",
    LABELS_WRITE = "labels:write",
    PROFILE_WRITE = "profile:write",
    CATALOG_READ = "catalog:read",
    CATALOG_SEND = "catalog:send",
    TEMPLATES_READ = "templates:read",
    TEMPLATES_WRITE = "templates:write",
    WEBHOOKS_READ = "webhooks:read",
    WEBHOOKS_WRITE = "webhooks:write",
    AUTOMATION_READ = "automation:read",
    AUTOMATION_WRITE = "automation:write",
    CHANNELS_READ = "channels:read",
    CHANNELS_WRITE = "channels:write",
    STATUS_READ = "status:read",
    STATUS_SEND = "status:send",
    STATUS_DELETE = "status:delete",
    MEDIA_CONVERT = "media:convert",
    CALLS_MANAGE = "calls:manage",
    SEARCH_READ = "search:read",
    EVENTS_READ = "events:read",
    AUDIT_READ = "audit:read",
    STATS_READ = "stats:read",
    SETTINGS_READ = "settings:read",
    INFRA_READ = "infra:read",
    INFRA_WRITE = "infra:write",
    PLUGINS_READ = "plugins:read",
    PLUGINS_WRITE = "plugins:write",
    INTEGRATIONS_MANAGE = "integrations:manage",
    APIKEYS_MANAGE = "apikeys:manage"
}
export declare const API_KEY_CAPABILITIES: readonly ApiKeyCapability[];
export declare function normalizeDeniedCapabilities(list: readonly string[] | null | undefined): ApiKeyCapability[] | null;
export declare function apiKeyDeniedCapabilities(apiKey: Pick<ApiKey, 'deniedPermissions'> | null | undefined): ApiKeyCapability[];
export declare function hasUnrecognizedDeniedEntry(apiKey: Pick<ApiKey, 'deniedPermissions'> | null | undefined): boolean;
export declare function enforcedDeniedCapabilities(apiKey: Pick<ApiKey, 'deniedPermissions'> | null | undefined): ApiKeyCapability[];
export declare function hasBlockedCapabilities(apiKey: Pick<ApiKey, 'deniedPermissions'> | null | undefined): boolean;
export declare function isCapabilityDenied(apiKey: Pick<ApiKey, 'deniedPermissions'> | null | undefined, capability: ApiKeyCapability): boolean;
export declare function eventCapabilities(event: string): readonly ApiKeyCapability[];
export declare function isEventDenied(apiKey: Pick<ApiKey, 'deniedPermissions'> | null | undefined, event: string): boolean;
