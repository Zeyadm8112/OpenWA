import { Repository } from 'typeorm';
import { Session, SessionStatus } from './entities/session.entity';
import { EventsGateway } from '../events/events.gateway';
import { WebhookService } from '../webhook/webhook.service';
import { type createLogger } from '../../common/services/logger.service';
import type { SessionRows } from './session-row-park';
export interface UpdateStatusOptions {
    canAnnounce?: () => boolean;
    ownerNodeId?: string;
    allowUnowned?: boolean;
}
export declare class SessionStatusBroadcaster {
    readonly lastDispatchedStatus: Map<string, SessionStatus>;
    private readonly sessionRepository;
    private readonly eventsGateway;
    private readonly webhookService;
    private readonly logger;
    private readonly rows?;
    constructor(deps: {
        sessionRepository: Repository<Session>;
        eventsGateway: EventsGateway;
        webhookService: WebhookService;
        logger: ReturnType<typeof createLogger>;
        rows?: SessionRows;
    });
    updateStatus(id: string, status: SessionStatus, options?: (() => boolean) | UpdateStatusOptions): Promise<boolean>;
    announce(id: string, status: SessionStatus): void;
    clear(id: string): void;
}
