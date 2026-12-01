import { CallLinkType, MediaInput } from '../interfaces/whatsapp-engine.interface';
import { type WwebjsEngineHost } from './wwebjs-host';
export declare function readStatusSetterInPage(): boolean;
export declare class WwebjsProfile {
    private readonly host;
    constructor(host: WwebjsEngineHost);
    private client;
    createCallLink(type: CallLinkType, startTime: number): Promise<string>;
    private ownAccountId;
    deleteProfilePicture(): Promise<void>;
    setProfileName(name: string): Promise<void>;
    setProfileStatus(status: string): Promise<void>;
    setProfilePicture(media: MediaInput): Promise<void>;
}
