import { Channel, ChannelMessage } from '../interfaces/whatsapp-engine.interface';
import { type WwebjsEngineHost } from './wwebjs-host';
export type ChannelWrite = 'delete' | 'mute' | 'unmute' | 'unsubscribe';
export declare function runChannelWriteInPage(write: ChannelWrite, channelId: string): Promise<{
    status: number;
} | 'no-helpers'>;
export declare class WwebjsChannels {
    private readonly host;
    constructor(host: WwebjsEngineHost);
    private client;
    private withPage;
    getSubscribedChannels(): Promise<Channel[]>;
    createChannel(name: string, description?: string): Promise<Channel>;
    demoteChannelAdmin(_channelId: string, _userId: string): Promise<void>;
    transferChannelOwnership(_channelId: string, _newOwnerId: string): Promise<void>;
    private writeToChannel;
    deleteChannel(channelId: string): Promise<void>;
    muteChannel(channelId: string, mute: boolean): Promise<void>;
    getChannelById(channelId: string): Promise<Channel | null>;
    subscribeToChannel(_inviteCode: string): Promise<Channel>;
    unsubscribeFromChannel(channelId: string): Promise<void>;
    getChannelMessages(channelId: string, limit?: number): Promise<ChannelMessage[]>;
}
