import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { ApiKey } from './entities/api-key.entity';
import { BrowserSessionLogoutResponseDto, BrowserSessionResponseDto } from './dto';
import { BrowserSessionService } from './browser-session.service';
import { EngineFactory } from '../../engine/engine.factory';
import { AuditService } from '../audit/audit.service';
import { AuthService } from './auth.service';
export declare class BrowserSessionController {
    private readonly browserSessionService;
    private readonly engineFactory;
    private readonly configService;
    private readonly auditService;
    private readonly authService;
    private readonly logger;
    private insecureCookieWarned;
    constructor(browserSessionService: BrowserSessionService, engineFactory: EngineFactory, configService: ConfigService, auditService: AuditService, authService: AuthService);
    private auditContext;
    private revokeAndAudit;
    createSession(apiKey: ApiKey | undefined, req: Request, res: Response): Promise<BrowserSessionResponseDto>;
    getSession(apiKey: ApiKey | undefined, res: Response): BrowserSessionResponseDto;
    deleteSession(req: Request, res: Response): Promise<BrowserSessionLogoutResponseDto>;
}
