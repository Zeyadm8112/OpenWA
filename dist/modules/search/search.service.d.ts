import { ConfigService } from '@nestjs/config';
import { SearchProviderRegistry } from './search-provider.registry';
import type { SearchQuery, SearchResults } from './search.types';
import { ChatScopeService } from '../auth/chat-scope.service';
export declare class SearchService {
    private readonly registry;
    private readonly chatScope?;
    private readonly configService?;
    constructor(registry: SearchProviderRegistry, chatScope?: ChatScopeService | undefined, configService?: ConfigService | undefined);
    search(query: SearchQuery, callerSessionIds?: string[], callerChatIds?: string[]): Promise<SearchResults>;
    health(): Promise<import("./search.types").SearchHealth>;
}
