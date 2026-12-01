import type { Repository } from 'typeorm';
import type { Message } from './entities/message.entity';
export declare function engineChatOf(messages: Repository<Message>, sessionId: string, chatId: string, messageId: string, thread: (chatId: string) => Promise<string[]>): Promise<string>;
