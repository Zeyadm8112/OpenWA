import { ApiKeyRole } from '../entities/api-key.entity';
import { ApiKeyCapability } from '../api-key-permissions';
export declare const ALLOWED_CHATS_MAX = 2000;
export declare class CreateApiKeyDto {
    name: string;
    role?: ApiKeyRole;
    allowedIps?: string[];
    allowedSessions?: string[];
    allowedChats?: string[];
    deniedPermissions?: ApiKeyCapability[];
    expiresAt?: string;
}
export declare class ApiKeyResponseDto {
    id: string;
    name: string;
    keyPrefix: string;
    role: ApiKeyRole;
    allowedIps?: string[];
    allowedSessions?: string[];
    allowedChats?: string[];
    deniedPermissions?: ApiKeyCapability[];
    isActive: boolean;
    expiresAt?: Date;
    lastUsedAt?: Date;
    usageCount: number;
    createdAt: Date;
}
export declare class ApiKeyCreatedResponseDto extends ApiKeyResponseDto {
    apiKey: string;
}
export declare class ValidateApiKeyResponseDto {
    valid: boolean;
    role?: ApiKeyRole;
    engineType?: string;
    scoped?: boolean;
    deniedPermissions?: ApiKeyCapability[];
}
export declare class BrowserSessionResponseDto extends ValidateApiKeyResponseDto {
    apiKeyId: string;
}
export declare class BrowserSessionLogoutResponseDto {
    ok: boolean;
}
export declare class UpdateApiKeyDto {
    name?: string;
    role?: ApiKeyRole;
    allowedIps?: string[];
    allowedSessions?: string[];
    allowedChats?: string[];
    deniedPermissions?: ApiKeyCapability[];
    expiresAt?: string | null;
}
