import { ConflictException } from '@nestjs/common';
export declare const ALBUM_PARTIALLY_SENT = "ALBUM_PARTIALLY_SENT";
export declare class AlbumPartialSendError extends ConflictException {
    constructor(albumId: string, sent: Array<{
        index: number;
        messageId: string;
    }>, total: number);
}
