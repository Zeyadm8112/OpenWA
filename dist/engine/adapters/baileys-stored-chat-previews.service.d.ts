import { Repository } from 'typeorm';
import { Message } from '../../modules/message/entities/message.entity';
import type { MessageType } from '../interfaces/whatsapp-engine.interface';
export interface StoredChatPreview {
    chatId: string;
    id: string;
    fromMe: boolean;
    author?: string;
    timestamp: number;
    body?: string;
    type?: MessageType;
    name?: string;
}
export declare function ownAccountIds(phone: string): string[];
export interface StoredChatPreviewSource {
    latestPerChat(sessionId: string, ownIds: string[], limit: number): Promise<StoredChatPreview[]>;
}
export declare class StoredChatPreviewService implements StoredChatPreviewSource {
    private readonly repo;
    constructor(repo: Repository<Message>);
    latestPerChat(sessionId: string, ownIds: string[], limit: number): Promise<StoredChatPreview[]>;
}
