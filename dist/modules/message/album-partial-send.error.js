"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AlbumPartialSendError = exports.ALBUM_PARTIALLY_SENT = void 0;
const common_1 = require("@nestjs/common");
exports.ALBUM_PARTIALLY_SENT = 'ALBUM_PARTIALLY_SENT';
class AlbumPartialSendError extends common_1.ConflictException {
    constructor(albumId, sent, total) {
        super({
            statusCode: common_1.HttpStatus.CONFLICT,
            error: 'Conflict',
            message: `The album failed at photo ${sent.length + 1} of ${total}, after its header had gone out: the photos before ` +
                'it went out, and it may have too. Check the chat before sending any of them again.',
            code: exports.ALBUM_PARTIALLY_SENT,
            albumId,
            sent,
        });
    }
}
exports.AlbumPartialSendError = AlbumPartialSendError;
//# sourceMappingURL=album-partial-send.error.js.map