import { WebhookService } from './webhook.service';
import { CreateWebhookDto, UpdateWebhookDto, WebhookResponseDto } from './dto';
import { ApiKey } from '../auth/entities/api-key.entity';
import { AuditService } from '../audit/audit.service';
export declare class WebhookController {
    private readonly webhookService;
    private readonly audit;
    constructor(webhookService: WebhookService, audit: AuditService);
    private assertEventsAllowed;
    private record;
    create(sessionId: string, dto: CreateWebhookDto, apiKey?: ApiKey): Promise<WebhookResponseDto>;
    findBySession(sessionId: string): Promise<WebhookResponseDto[]>;
    findOne(sessionId: string, id: string): Promise<WebhookResponseDto>;
    update(sessionId: string, id: string, dto: UpdateWebhookDto, apiKey?: ApiKey): Promise<WebhookResponseDto>;
    test(sessionId: string, id: string): Promise<{
        success: boolean;
        statusCode?: number;
        error?: string;
    }>;
    delete(sessionId: string, id: string, apiKey?: ApiKey): Promise<void>;
}
