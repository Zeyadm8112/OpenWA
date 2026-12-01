import { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Repository } from 'typeorm';
import { Message } from '../message/entities/message.entity';
import { StorageService } from '../../common/storage/storage.service';
export declare const CHAT_MEDIA_PREFIX = "chat-media/";
export declare const DEFAULT_ARCHIVE_MAX_BYTES: number;
export declare class ChatMediaArchiveService implements OnModuleInit, OnModuleDestroy {
    private readonly repository;
    private readonly storageService;
    private readonly configService;
    private readonly logger;
    private stopMaintenance;
    private readonly orphanFirstSeenAt;
    private purgeCursor?;
    private stopping;
    private readonly inFlightMaintenance;
    private readonly archiveLimiter;
    constructor(repository: Repository<Message>, storageService: StorageService, configService: ConfigService);
    get enabled(): boolean;
    get replacesInline(): boolean;
    onModuleInit(): void;
    onModuleDestroy(): Promise<void>;
    private trackMaintenance;
    private get dbClosed();
    private get closed();
    archive(row: Pick<Message, 'id' | 'sessionId' | 'metadata' | 'mediaPath'>): Promise<string | null>;
    private archiveAdmitted;
    private verifyStoredReadback;
    getMedia(sessionId: string, chatIds: string[], waMessageId: string): Promise<{
        path: string;
        mimetype: string;
    } | null>;
    purgeExpired(now: number): Promise<number>;
    private runPurgeExpired;
    private dropArchivedMarkers;
    sweepOrphanedMedia(now?: number): Promise<number>;
    private runSweepOrphanedMedia;
}
