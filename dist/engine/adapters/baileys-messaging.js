"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BaileysMessaging = exports.CONNECTION_LOST_DURING_MESSAGE_CHANGE = exports.CONNECTION_LOST_DURING_STATUS_REVOKE = exports.CONNECTION_LOST_DURING_STATUS_POST = exports.CONNECTION_LOST_DURING_SEND_MESSAGE = exports.MAX_STICKER_FRAMES = void 0;
exports.loadSharp = loadSharp;
exports.blockSvgDecoding = blockSvgDecoding;
exports.assertReadableImage = assertReadableImage;
exports.resolveMediaBuffer = resolveMediaBuffer;
exports.mapSendRefusal = mapSendRefusal;
exports.uploadBeforeRelay = uploadBeforeRelay;
const baileys_identity_query_1 = require("./baileys-identity-query");
const recovery_queue_1 = require("../../common/utils/recovery-queue");
const safe_link_preview_1 = require("./safe-link-preview");
const baileys_groups_1 = require("./baileys-groups");
const baileys_group_mapper_1 = require("./baileys-group-mapper");
const vcard_1 = require("./vcard");
const baileys_message_mapper_1 = require("./baileys-message-mapper");
const load_remote_media_1 = require("../../common/media/load-remote-media");
const common_1 = require("@nestjs/common");
const inbound_media_cap_1 = require("./inbound-media-cap");
const engine_not_ready_error_1 = require("../../common/errors/engine-not-ready.error");
const engine_refused_error_1 = require("../../common/errors/engine-refused.error");
const message_not_found_error_1 = require("../../common/errors/message-not-found.error");
const recipient_unreachable_error_1 = require("../../common/errors/recipient-unreachable.error");
const engine_transport_error_1 = require("../../common/errors/engine-transport.error");
const engine_throttled_error_1 = require("../../common/errors/engine-throttled.error");
const engine_not_sent_error_1 = require("../../common/errors/engine-not-sent.error");
const wa_id_1 = require("../identity/wa-id");
const baileys_query_deadline_1 = require("./baileys-query-deadline");
const concurrency_limiter_1 = require("../../common/utils/concurrency-limiter");
const baileys_audio_probe_1 = require("./baileys-audio-probe");
function isWebpBuffer(data) {
    return (data.length > 12 &&
        data.subarray(0, 4).toString('ascii') === 'RIFF' &&
        data.subarray(8, 12).toString('ascii') === 'WEBP');
}
async function loadSharp() {
    try {
        return (await import('sharp')).default;
    }
    catch (error) {
        throw (0, engine_not_sent_error_1.markNothingSent)(new common_1.InternalServerErrorException(`Sticker conversion is unavailable: sharp could not load (${error instanceof Error ? error.message : String(error)}).`));
    }
}
async function blockSvgDecoding() {
    try {
        (await import('sharp')).default.block({ operation: ['VipsForeignLoadSvg'] });
    }
    catch {
    }
}
async function assertReadableImage(data) {
    const sharp = await import('sharp').then(module => module.default, () => undefined);
    if (!sharp)
        return;
    try {
        await sharp(data).metadata();
    }
    catch (error) {
        throw (0, engine_not_sent_error_1.markNothingSent)(new common_1.BadRequestException(`The picture could not be read as an image (SVG is not accepted): ${error instanceof Error ? error.message : String(error)}`));
    }
}
exports.MAX_STICKER_FRAMES = 500;
const imageConversions = new concurrency_limiter_1.ConcurrencyLimiter(2);
async function toPreviewJpeg(data) {
    const sharp = await loadSharp().catch(() => undefined);
    if (!sharp)
        return data;
    try {
        return await imageConversions.run(() => sharp(data)
            .rotate()
            .flatten({ background: '#ffffff' })
            .resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true })
            .jpeg({ quality: 80 })
            .toBuffer());
    }
    catch (error) {
        throw (0, engine_not_sent_error_1.markNothingSent)(new common_1.BadRequestException(`The picture could not be read as an image (SVG is not accepted): ${error instanceof Error ? error.message : String(error)}`));
    }
}
async function toWebpSticker(data, mimetype) {
    if (isWebpBuffer(data)) {
        return data;
    }
    if (!mimetype.startsWith('image/')) {
        throw (0, engine_not_sent_error_1.markNothingSent)(new common_1.BadRequestException(`A sticker must be a WebP image, or an image this gateway can convert to one. Received '${mimetype}'.`));
    }
    const sharp = await loadSharp();
    try {
        const image = sharp(data, { animated: true });
        return await imageConversions.run(async () => {
            const { pages = 1 } = await image.metadata();
            if (pages > exports.MAX_STICKER_FRAMES) {
                throw (0, engine_not_sent_error_1.markNothingSent)(new common_1.BadRequestException(`The sticker animation has ${pages} frames; at most ${exports.MAX_STICKER_FRAMES} can be converted.`));
            }
            return image
                .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
                .webp()
                .toBuffer();
        });
    }
    catch (error) {
        if (error instanceof common_1.BadRequestException)
            throw error;
        throw (0, engine_not_sent_error_1.markNothingSent)(new common_1.BadRequestException(`The sticker image could not be converted to WebP: ${error instanceof Error ? error.message : String(error)}`));
    }
}
const GENERIC_FETCHED_TYPES = new Set(['', 'application/octet-stream', 'binary/octet-stream']);
async function resolveMediaBuffer(media, sessionProxyUrl, fallbackType, opts = {}) {
    const { maxBytes } = opts;
    const refuseOver = (bytes) => {
        if (maxBytes !== undefined && bytes > maxBytes) {
            throw (0, engine_not_sent_error_1.markNothingSent)(new common_1.PayloadTooLargeException(`Media exceeds the ${maxBytes}-byte limit`));
        }
    };
    if (Buffer.isBuffer(media.data)) {
        refuseOver(media.data.length);
        return { data: media.data, mimetype: media.mimetype };
    }
    if (/^https?:\/\//i.test(media.data)) {
        const fetched = await (maxBytes === undefined
            ? (0, load_remote_media_1.loadRemoteMediaBuffer)(media.data, sessionProxyUrl)
            : (0, load_remote_media_1.loadRemoteMediaBuffer)(media.data, sessionProxyUrl, { maxBytes }));
        const callerMimetype = media.mimetype && media.mimetype !== 'application/octet-stream' ? media.mimetype : null;
        const unknown = fallbackType !== undefined && GENERIC_FETCHED_TYPES.has(fetched.mimetype.toLowerCase());
        return { data: fetched.data, mimetype: callerMimetype ?? (unknown ? fallbackType : fetched.mimetype) };
    }
    refuseOver(Buffer.byteLength(media.data, 'base64'));
    return { data: Buffer.from(media.data, 'base64'), mimetype: media.mimetype };
}
const CONNECTION_CLOSED = 428;
exports.CONNECTION_LOST_DURING_SEND_MESSAGE = 'The WhatsApp connection was replaced or stopped while the message was being sent, and it may or may not have ' +
    'been sent. Check the chat before sending it again.';
exports.CONNECTION_LOST_DURING_STATUS_POST = 'The WhatsApp connection was replaced or stopped while the status was being posted, and it may or may not have ' +
    'been published. Check your status before posting it again.';
exports.CONNECTION_LOST_DURING_STATUS_REVOKE = 'The WhatsApp connection was replaced or stopped while the status was being revoked, and it may or may not have ' +
    'been removed. Check your status before deleting it again.';
exports.CONNECTION_LOST_DURING_MESSAGE_CHANGE = 'The WhatsApp connection was replaced or stopped while the change was being written, and it may or may not have ' +
    'been applied. Check the chat before repeating it.';
function mapSendRefusal(error) {
    const code = (0, baileys_groups_1.refusedStatusCode)(error);
    if (code === 429)
        return new engine_throttled_error_1.EngineThrottledError('WhatsApp rate-limited the send (code 429)');
    if (code === 408)
        return new engine_transport_error_1.EngineTransportError('WhatsApp timed out a query the send depends on (code 408)');
    const boom = error;
    if (typeof error === 'number' || (boom?.isBoom === true && boom.output?.statusCode === CONNECTION_CLOSED)) {
        return new engine_not_sent_error_1.EngineNotSentError('The WhatsApp connection closed before the message was sent');
    }
    return error;
}
function uploadBeforeRelay(sock) {
    return async (filePath, options) => {
        try {
            return await sock.waUploadToServer(filePath, options);
        }
        catch (error) {
            throw (0, engine_not_sent_error_1.markNothingSent)(error);
        }
    };
}
const NUMBER_ID_CACHE_MAX_ENTRIES = 5000;
const NUMBER_ID_CACHE_TTL_MS = 15 * 60_000;
const LID_CONFIRMATION_MAX_ENTRIES = 5000;
const LID_CONFIRMATION_MAX_QUEUED = 1000;
const LID_CONFIRMATION_TTL_MS = 15 * 60_000;
function isInvalidRecipientSendError(error) {
    if (error instanceof recipient_unreachable_error_1.RecipientUnreachableError)
        return true;
    const code = (0, baileys_groups_1.refusedStatusCode)(error);
    if (code === 400 || code === 404)
        return true;
    const err = error;
    const status = err?.output?.statusCode ?? err?.statusCode ?? err?.status;
    return status === 400 || status === 404;
}
class BaileysMessaging {
    host;
    queryBudgetMs;
    numberIdCache = new Map();
    numberIdInFlight = new Map();
    numberIdCacheGeneration = 0;
    lidConfirmations = new Map();
    lidConfirmationGate = new concurrency_limiter_1.ConcurrencyLimiter(1, LID_CONFIRMATION_MAX_QUEUED);
    lidConfirmationPausedUntil = 0;
    constructor(host, queryBudgetMs = baileys_query_deadline_1.BAILEYS_QUERY_BUDGET_MS) {
        this.host = host;
        this.queryBudgetMs = queryBudgetMs;
    }
    clearNumberIdCache() {
        this.numberIdCacheGeneration++;
        this.numberIdCache.clear();
        this.numberIdInFlight.clear();
        this.lidConfirmations.clear();
    }
    resolveNumberIdCached(jid, sock) {
        const key = (0, wa_id_1.userPart)(this.host.toEngineJid(jid));
        if (!key)
            return this.getNumberId(jid);
        const cached = this.numberIdCache.get(key);
        if (cached) {
            const elapsed = Date.now() - cached.storedAt;
            if (elapsed >= 0 && elapsed < NUMBER_ID_CACHE_TTL_MS) {
                this.numberIdCache.delete(key);
                this.numberIdCache.set(key, cached);
                return Promise.resolve(cached.numberId);
            }
            this.numberIdCache.delete(key);
        }
        const joined = this.numberIdInFlight.get(key);
        if (joined)
            return joined;
        const generation = this.numberIdCacheGeneration;
        const pending = this.getNumberId(jid).then(numberId => {
            if (this.numberIdInFlight.get(key) === pending) {
                this.numberIdInFlight.delete(key);
            }
            if (numberId !== null && generation === this.numberIdCacheGeneration && this.host.getSocketOrNull() === sock) {
                this.storeNumberIdCache(key, numberId);
            }
            return numberId;
        }, (error) => {
            if (this.numberIdInFlight.get(key) === pending) {
                this.numberIdInFlight.delete(key);
            }
            throw error;
        });
        this.numberIdInFlight.set(key, pending);
        return pending;
    }
    storeNumberIdCache(key, numberId) {
        this.numberIdCache.delete(key);
        this.numberIdCache.set(key, { numberId, storedAt: Date.now() });
        while (this.numberIdCache.size > NUMBER_ID_CACHE_MAX_ENTRIES) {
            const oldest = this.numberIdCache.keys().next().value;
            if (oldest === undefined)
                break;
            this.numberIdCache.delete(oldest);
        }
    }
    confirmed(work, operation) {
        return (0, baileys_query_deadline_1.confirmedWrite)(work, this.queryBudgetMs, operation);
    }
    uploadTimeoutMs() {
        return this.host.sessionProxyUrl() ? this.queryBudgetMs : undefined;
    }
    sock(expected) {
        let socket;
        try {
            this.host.ensureReady();
            socket = this.host.getSocket();
        }
        catch (error) {
            throw (0, engine_not_sent_error_1.markNothingSent)(error);
        }
        if (expected && socket !== expected)
            throw (0, engine_not_sent_error_1.markNothingSent)(new engine_not_ready_error_1.EngineNotReadyError());
        return socket;
    }
    ensureReadyToSend(expected) {
        return this.sock(expected);
    }
    async previewThumbnail(preview, expected) {
        let data;
        if (preview.thumbnailBase64) {
            data = Buffer.from(preview.thumbnailBase64, 'base64');
        }
        else if (preview.thumbnailUrl) {
            ({ data } = await (0, load_remote_media_1.loadRemoteMediaBuffer)(preview.thumbnailUrl, this.host.sessionProxyUrl(), {
                maxBytes: load_remote_media_1.LINK_PREVIEW_THUMBNAIL_MAX_BYTES,
            }));
        }
        else {
            return {};
        }
        await assertReadableImage(data);
        const image = await toPreviewJpeg(data);
        const lib = await this.host.loadLib();
        const sock = this.sock(expected);
        try {
            const { imageMessage } = await lib.prepareWAMessageMedia({ image }, {
                upload: sock.waUploadToServer,
                mediaTypeOverride: 'thumbnail-link',
                mediaUploadTimeoutMs: this.uploadTimeoutMs(),
            });
            this.sock(sock);
            if (!imageMessage)
                return {};
            return {
                ...(imageMessage.jpegThumbnail ? { jpegThumbnail: Buffer.from(imageMessage.jpegThumbnail) } : {}),
                highQualityThumbnail: imageMessage,
            };
        }
        catch (error) {
            this.sock(sock);
            if (error instanceof engine_not_ready_error_1.EngineNotReadyError)
                throw (0, engine_not_sent_error_1.markNothingSent)(error);
            this.host.logger.warn('Link preview image upload failed; sending the preview without it', {
                error: error instanceof Error ? error.message : String(error),
            });
            return {};
        }
    }
    async sendTextMessage(chatId, text, mentions, sendOptions) {
        const socket = this.ensureReadyToSend();
        const jid = await this.toDeliverableJid(chatId, socket);
        const options = {
            ...(this.withEphemeral(jid) ?? {}),
            getUrlInfo: (text) => (0, safe_link_preview_1.generateSafeLinkPreview)(text, { sessionProxyUrl: this.host.sessionProxyUrl() }),
            ...((await this.quoteOption(sendOptions?.quotedMessageId, socket)) ?? {}),
        };
        const content = async () => ({
            text,
            ...this.withMentions(mentions),
            ...(sendOptions?.linkPreview === true ? {} : { linkPreview: null }),
            ...(sendOptions?.customPreview
                ? {
                    linkPreview: {
                        'matched-text': sendOptions.customPreview.url,
                        'canonical-url': sendOptions.customPreview.url,
                        title: sendOptions.customPreview.title,
                        ...(sendOptions.customPreview.description ? { description: sendOptions.customPreview.description } : {}),
                        ...(await this.previewThumbnail(sendOptions.customPreview, socket)),
                    },
                }
                : {}),
        });
        const renamed = {};
        const sent = await this.send(jid, content, options, socket, true, renamed);
        if (sent) {
            void this.host.putStoredMessage(sent)?.catch(err => this.host.logger.warn('Failed to persist sent message to store', {
                error: err instanceof Error ? err.message : String(err),
            }));
            this.host.recordMessage(sent, 'text');
            void this.emitOwnSendEcho(sent);
            this.confirmLidAfterSend(renamed.phone ?? chatId, renamed.jid ?? jid, socket);
        }
        return {
            id: sent?.key?.id ?? '',
            timestamp: this.host.toUnixSeconds(sent?.messageTimestamp),
            ...(renamed.phone ? { resolvedChatId: renamed.phone } : {}),
            ...this.deliveredChat(chatId, renamed.to ?? jid),
        };
    }
    async checkNumberExists(number) {
        return (await this.getNumberId(number)) !== null;
    }
    async getNumberId(number) {
        this.host.ensureReady();
        const results = await (0, baileys_query_deadline_1.guardLookup)((0, baileys_query_deadline_1.withQueryDeadline)(this.sock().onWhatsApp(number), this.queryBudgetMs, 'WhatsApp did not answer the number-check query in time'), 'The number check');
        if (results === undefined) {
            throw new engine_transport_error_1.EngineTransportError('WhatsApp did not answer the number-check query');
        }
        const hit = results[0];
        return hit?.exists ? this.host.toNeutralJid(hit.jid) : null;
    }
    async sendChatState(chatId, state) {
        this.host.ensureReady();
        const presence = state === 'typing' ? 'composing' : state === 'recording' ? 'recording' : 'paused';
        try {
            await this.sock().sendPresenceUpdate(presence, await this.toDeliverableJid(chatId));
        }
        catch (error) {
            this.host.logger.warn(`Could not set chat state '${state}' for ${chatId} (best-effort)`, {
                error: String(error),
            });
        }
    }
    async setOnlinePresence(available) {
        this.host.ensureReady();
        if (!this.sock().authState?.creds?.me?.name) {
            throw new engine_not_ready_error_1.EngineNotReadyError('The account push name is not available yet, so this presence update would be ignored. Retry once the session has synced its profile name.');
        }
        await this.sock().sendPresenceUpdate(available ? 'available' : 'unavailable');
    }
    async subscribeToPresence(chatId) {
        this.host.ensureReady();
        await this.sock().presenceSubscribe(await this.toDeliverableJid(chatId));
    }
    async sendProductMessage(chatId, product, body, expected) {
        const socket = this.ensureReadyToSend(expected);
        if (!product.imageUrl) {
            throw (0, engine_not_sent_error_1.markNothingSent)(new common_1.BadRequestException(`Product ${product.id} has no image — a product card requires one`));
        }
        if (!/^https?:\/\//i.test(product.imageUrl)) {
            throw (0, engine_not_sent_error_1.markNothingSent)(new common_1.BadRequestException(`Product ${product.id} imageUrl must be an http(s) URL`));
        }
        const { data: productImage } = await (0, load_remote_media_1.loadRemoteMediaBuffer)(product.imageUrl, this.host.sessionProxyUrl());
        const content = {
            product: {
                productId: product.id,
                title: product.name,
                description: product.description,
                currencyCode: product.currency,
                priceAmount1000: product.price === undefined ? undefined : Math.round(product.price * 1000),
                retailerId: product.retailerId,
                url: product.url || undefined,
                productImage,
            },
            businessOwnerJid: this.host.toEngineJid(this.host.normalizedSelfJid()),
            body,
        };
        return this.sendContent(chatId, content, undefined, socket);
    }
    async sendImageMessage(chatId, media) {
        const socket = this.ensureReadyToSend();
        const { data, mimetype } = await resolveMediaBuffer(media, this.host.sessionProxyUrl(), 'image/jpeg');
        return this.sendContent(chatId, {
            image: data,
            caption: media.caption,
            mimetype,
            ...this.withMentions(media.mentions),
        }, await this.quoteOption(media.quotedMessageId, socket), socket);
    }
    async sendVideoMessage(chatId, media) {
        const socket = this.ensureReadyToSend();
        const { data, mimetype } = await resolveMediaBuffer(media, this.host.sessionProxyUrl(), 'video/mp4');
        return this.sendContent(chatId, async () => ({
            video: data,
            caption: media.caption,
            mimetype,
            ...(await (0, baileys_audio_probe_1.describeVideo)(data)),
            ...this.withMentions(media.mentions),
        }), await this.quoteOption(media.quotedMessageId, socket), socket);
    }
    async sendAudioMessage(chatId, media) {
        const socket = this.ensureReadyToSend();
        const { data, mimetype } = await resolveMediaBuffer(media, this.host.sessionProxyUrl(), 'audio/mpeg');
        const ptt = media.ptt ?? false;
        return this.sendContent(chatId, async () => ({
            audio: data,
            mimetype,
            ptt,
            ...(await (0, baileys_audio_probe_1.describeAudio)(data, ptt)),
            ...this.withMentions(media.mentions),
        }), await this.quoteOption(media.quotedMessageId, socket), socket);
    }
    async sendDocumentMessage(chatId, media) {
        const socket = this.ensureReadyToSend();
        const { data, mimetype } = await resolveMediaBuffer(media, this.host.sessionProxyUrl(), 'application/octet-stream');
        return this.sendContent(chatId, {
            document: data,
            mimetype,
            fileName: media.filename ?? 'file',
            caption: media.caption,
            ...this.withMentions(media.mentions),
        }, await this.quoteOption(media.quotedMessageId, socket), socket);
    }
    async sendAlbumMessage(chatId, media, progress) {
        const socket = this.ensureReadyToSend();
        const { kind } = (0, wa_id_1.parseWaId)(chatId);
        if (kind === 'newsletter' || kind === 'status' || kind === 'broadcast') {
            throw (0, engine_not_sent_error_1.markNothingSent)(new common_1.BadRequestException('send-album goes to a contact or a group, not a channel, status or broadcast list'));
        }
        const photos = await this.resolveAlbumPhotos(media);
        const header = {};
        const announcement = { album: { expectedImageCount: photos.length, expectedVideoCount: 0 } };
        await this.sendContent(chatId, announcement, undefined, socket, {
            onSent: (sent, route) => Object.assign(header, { sent, route }),
        });
        const parentKey = header.sent?.key;
        const albumId = parentKey?.id;
        if (!albumId)
            throw new engine_transport_error_1.EngineTransportError('WhatsApp returned no album header, so no photo was sent');
        for (const [index, photo] of photos.entries()) {
            await progress.beforeTile(index, albumId);
            const result = await this.sendContent(chatId, {
                image: photo.data,
                mimetype: photo.mimetype,
                caption: photo.caption,
                ...this.withMentions(photo.mentions),
                albumParentKey: parentKey,
            }, undefined, socket, { route: header.route, album: { id: albumId, index } });
            await progress.tileSent(index, result);
        }
        return { albumId };
    }
    async resolveAlbumPhotos(media) {
        const perPhoto = (0, inbound_media_cap_1.inboundMediaMaxBytes)();
        const total = 2 * perPhoto;
        let left = total;
        const photos = [];
        for (const [index, item] of media.entries()) {
            const maxBytes = Math.min(perPhoto, left);
            const tooLarge = () => (0, engine_not_sent_error_1.markNothingSent)(new common_1.PayloadTooLargeException(`Album photo ${index + 1} does not fit: each photo may be up to ${perPhoto} bytes, ` +
                `and all of them up to ${total} bytes together`));
            const { data, mimetype } = await resolveMediaBuffer(item, this.host.sessionProxyUrl(), 'image/jpeg', {
                maxBytes,
            }).catch((error) => {
                throw error instanceof common_1.PayloadTooLargeException ? tooLarge() : error;
            });
            if (data.length > maxBytes)
                throw tooLarge();
            if (!mimetype.toLowerCase().startsWith('image/')) {
                throw (0, engine_not_sent_error_1.markNothingSent)(new common_1.BadRequestException(`Album photo ${index + 1} is not an image (${mimetype})`));
            }
            await assertReadableImage(data);
            left -= data.length;
            photos.push({ data, mimetype, caption: item.caption, mentions: item.mentions });
        }
        return photos;
    }
    async createCallLink(type, startTime) {
        this.host.ensureReady();
        const lib = await this.host.loadLib();
        let token;
        try {
            token = await this.confirmed(this.sock().createCallLink(type, { startTime: Math.floor(startTime / 1000) }), 'the call link');
        }
        catch (err) {
            throw err instanceof engine_transport_error_1.EngineTransportError ? new Error(err.message) : err;
        }
        if (!token) {
            throw new engine_refused_error_1.EngineRefusedError('WhatsApp did not return a call link');
        }
        return `${type === 'video' ? lib.CALL_VIDEO_PREFIX : lib.CALL_AUDIO_PREFIX}${token}`;
    }
    async sendStickerMessage(chatId, media) {
        const socket = this.ensureReadyToSend();
        const { data, mimetype } = await resolveMediaBuffer(media, this.host.sessionProxyUrl());
        return this.sendContent(chatId, { sticker: await toWebpSticker(data, mimetype), ...this.withMentions(media.mentions) }, await this.quoteOption(media.quotedMessageId, socket), socket);
    }
    async sendLocationMessage(chatId, location) {
        const socket = this.ensureReadyToSend();
        return this.sendContent(chatId, {
            location: {
                degreesLatitude: location.latitude,
                degreesLongitude: location.longitude,
                name: location.description,
                address: location.address,
            },
        }, await this.quoteOption(location.quotedMessageId, socket), socket);
    }
    async sendContactMessage(chatId, contact) {
        const socket = this.ensureReadyToSend();
        return this.sendContent(chatId, {
            contacts: {
                displayName: contact.name,
                contacts: [{ displayName: (0, vcard_1.stripLineBreaks)(contact.name), vcard: (0, vcard_1.buildVCard)(contact) }],
            },
        }, await this.quoteOption(contact.quotedMessageId, socket), socket);
    }
    async sendPollMessage(chatId, poll) {
        const socket = this.ensureReadyToSend();
        return this.sendContent(chatId, {
            poll: {
                name: poll.name,
                values: poll.options,
                selectableCount: poll.allowMultipleAnswers ? 0 : 1,
            },
        }, await this.quoteOption(poll.quotedMessageId, socket), socket);
    }
    async replyToMessage(chatId, quotedMsgId, text, mentions, options) {
        this.ensureReadyToSend();
        const socket = this.sock();
        const quoted = await this.requireStored(quotedMsgId);
        await this.assertStoredInChat(quoted, options?.quotedChatId ?? chatId, quotedMsgId, socket);
        return this.sendContent(chatId, { text, ...this.withMentions(mentions) }, { quoted }, socket);
    }
    async clickButton(chatId, messageId, buttonId, text) {
        this.ensureReadyToSend();
        const socket = this.sock();
        const quoted = await this.requireStored(messageId);
        await this.assertStoredInChat(quoted, chatId, messageId, socket);
        const b = await this.host.loadLib();
        const normalized = b.normalizeMessageContent(quoted.message ?? undefined) ?? quoted.message ?? {};
        const contentType = b.getContentType(normalized);
        const resolved = (0, baileys_message_mapper_1.resolveBaileysButtonClick)(normalized, contentType, buttonId, text);
        if (!resolved.ok) {
            if (resolved.error === 'unknown_button') {
                throw (0, engine_not_sent_error_1.markNothingSent)(new common_1.BadRequestException(`buttonId "${buttonId}" is not among the clickable choices on message ${messageId}`));
            }
            throw (0, engine_not_sent_error_1.markNothingSent)(new common_1.BadRequestException(`message ${messageId} is not a WhatsApp Business button/list prompt that can be clicked`));
        }
        const result = await this.sendContent(chatId, resolved.payload.content, { quoted }, socket);
        return { ...result, body: resolved.payload.text };
    }
    async forwardMessage(fromChatId, toChatId, messageId) {
        this.ensureReadyToSend();
        const socket = this.sock();
        const forward = await this.requireStored(messageId);
        await this.assertStoredInChat(forward, fromChatId, messageId, socket);
        return this.sendContent(toChatId, { forward }, undefined, socket);
    }
    async reactToMessage(chatId, messageId, emoji) {
        this.host.ensureReady();
        const socket = this.sock();
        const target = await this.requireStored(messageId);
        await this.assertStoredInChat(target, chatId, messageId, socket);
        await this.send(await this.toDeliverableJid(chatId, socket), { react: { text: emoji, key: target.key } }, undefined, socket);
    }
    async deleteMessage(chatId, messageId, forEveryone = true) {
        this.host.ensureReady();
        const socket = this.sock();
        const target = await this.requireStored(messageId, true);
        await this.assertStoredInChat(target, chatId, messageId, socket);
        const chatJid = target.key.remoteJid ?? chatId;
        const previewJid = (0, baileys_message_mapper_1.baileysChatJid)(chatJid, target.key.participant, target.key.fromMe === true);
        if (forEveryone &&
            (target.key.fromMe === true || (await this.selfIsGroupAdmin(target.key.remoteJid, socket)) !== false)) {
            const sent = await this.send(await this.toDeliverableJid(chatId, socket), { delete: target.key }, undefined, socket);
            this.host.recordMessageEdit(previewJid, messageId, '', 'revoked');
            this.host.markDeletedForEveryone(messageId);
            await this.changeStored(messageId, sent?.key?.id, stored => ({ ...stored, message: null }), {
                kind: 'blank',
                envelope: target.key,
                anyAuthor: true,
            });
            return { engineChatId: this.host.toNeutralJid(previewJid) };
        }
        await this.confirmed(this.sock(socket).chatModify({
            deleteForMe: {
                deleteMedia: true,
                key: target.key,
                timestamp: this.host.toUnixSeconds(target.messageTimestamp),
            },
        }, this.host.toEngineJid(chatJid)), 'the delete-for-me');
        this.host.recordMessageEdit(previewJid, messageId, '', 'revoked');
        return { engineChatId: this.host.toNeutralJid(previewJid) };
    }
    async selfIsGroupAdmin(jid, socket) {
        if (!jid?.endsWith('@g.us'))
            return false;
        const metadata = await (0, baileys_query_deadline_1.withQueryDeadline)(this.sock(socket).groupMetadata(jid), this.queryBudgetMs, 'WhatsApp did not answer the group metadata query in time');
        if (socket)
            this.sock(socket);
        const self = (0, baileys_group_mapper_1.findSelfParticipant)(metadata, this.host.normalizedSelfJid(), id => this.host.toNeutralJid(id));
        return self === undefined ? undefined : self.admin === 'admin' || self.admin === 'superadmin';
    }
    async editMessage(chatId, messageId, body, mentions) {
        this.host.ensureReady();
        const socket = this.sock();
        const target = await this.requireStored(messageId);
        await this.assertStoredInChat(target, chatId, messageId, socket);
        if (target.key.fromMe !== true) {
            throw new engine_refused_error_1.EngineRefusedError(`the edit of message ${messageId} was rejected — only the account's own messages can be edited`);
        }
        const b = await this.host.loadLib();
        const content = b.normalizeMessageContent(target.message ?? undefined);
        if (typeof content?.conversation !== 'string' &&
            !(content?.extendedTextMessage ?? content?.imageMessage ?? content?.videoMessage ?? content?.documentMessage)) {
            throw new engine_refused_error_1.EngineRefusedError(`the edit of message ${messageId} was rejected: only a text or a caption can be edited`);
        }
        const jid = await this.toDeliverableJid(chatId, socket);
        const editContent = { text: body, ...this.withMentions(mentions), edit: target.key };
        const sent = await this.send(jid, this.previewSafe(editContent), this.previewSafeOptions(editContent), socket);
        this.host.recordMessageEdit(target.key.remoteJid ?? chatId, messageId, body);
        await this.changeStored(messageId, sent?.key?.id, stored => {
            const content = b.normalizeMessageContent(stored.message ?? undefined);
            return content && (0, baileys_message_mapper_1.setBaileysText)(content, body) ? stored : null;
        }, { kind: 'text', envelope: target.key, anyAuthor: false, body });
        return {
            id: messageId,
            timestamp: this.host.toUnixSeconds(target.messageTimestamp),
            engineChatId: this.host.toNeutralJid(target.key.remoteJid ?? chatId),
        };
    }
    withMentions(mentions) {
        return mentions?.length ? { mentions: (0, baileys_groups_1.toEngineParticipants)(mentions, jid => this.host.toEngineJid(jid)) } : {};
    }
    async toDeliverableJid(chatId, expected) {
        const sock = this.sock(expected);
        const { kind, userPart: user } = (0, wa_id_1.parseWaId)(chatId);
        if (kind === 'lid')
            return `${user}@lid`;
        if (kind !== 'user')
            return chatId;
        const pn = this.host.toEngineJid(chatId);
        try {
            const lid = await (0, baileys_query_deadline_1.withQueryDeadline)(Promise.resolve(sock.signalRepository?.lidMapping?.getLIDForPN(pn)), this.queryBudgetMs, 'WhatsApp did not answer the recipient LID lookup in time');
            this.sock(sock);
            if (lid)
                this.host.recordLidMapping(`${(0, wa_id_1.userPart)(lid)}@lid`, pn, false);
            return lid ? `${(0, wa_id_1.userPart)(lid)}@lid` : pn;
        }
        catch (error) {
            this.sock(sock);
            if (error instanceof engine_not_ready_error_1.EngineNotReadyError) {
                throw (0, engine_not_sent_error_1.markNothingSent)(error);
            }
            if (error instanceof engine_transport_error_1.EngineTransportError)
                throw new engine_not_sent_error_1.EngineNotSentError(error.message);
            return pn;
        }
    }
    confirmLidAfterSend(chatId, jid, expected) {
        const { kind, userPart: phone } = (0, wa_id_1.parseWaId)(chatId);
        const { kind: sentTo, userPart: lid } = (0, wa_id_1.parseWaId)(jid);
        if (kind !== 'user' || sentTo !== 'lid' || !(0, wa_id_1.isIndividualWid)(chatId))
            return;
        const now = Date.now();
        if (now < this.lidConfirmationPausedUntil)
            return;
        const pair = `${lid}:${phone}`;
        const asked = this.lidConfirmations.get(pair);
        if (asked && now - asked.at < LID_CONFIRMATION_TTL_MS)
            return;
        const ask = { at: now };
        this.lidConfirmations.delete(pair);
        this.lidConfirmations.set(pair, ask);
        if (this.lidConfirmations.size > LID_CONFIRMATION_MAX_ENTRIES) {
            const [oldest] = this.lidConfirmations.keys();
            this.lidConfirmations.delete(oldest);
        }
        void this.lidConfirmationGate
            .run(async () => {
            if (this.lidConfirmations.get(pair) !== ask)
                return;
            if (Date.now() < this.lidConfirmationPausedUntil)
                return;
            const socket = this.sock(expected);
            const reported = await (0, baileys_query_deadline_1.withQueryDeadline)(Promise.resolve(this.host.findPersistedLidPhone?.(`${lid}@lid`)), this.queryBudgetMs, 'The phone the LID is reported with was not read in time');
            if (reported === phone)
                return;
            const library = await this.host.loadLib();
            this.sock(socket);
            const confirmed = await (0, baileys_identity_query_1.queryLidPhone)(socket, library, phone, lid, this.queryBudgetMs).catch((error) => {
                if (error instanceof engine_throttled_error_1.EngineThrottledError) {
                    this.lidConfirmationPausedUntil = Date.now() + LID_CONFIRMATION_TTL_MS;
                }
                throw error;
            });
            this.sock(socket);
            if (confirmed)
                this.host.recordLidMapping(`${lid}@lid`, `${phone}@s.whatsapp.net`);
        })
            .catch((error) => this.host.logger.warn('Could not confirm the LID a send went out to; the pair stays display data', {
            error: String(error),
        }));
    }
    withEphemeral(chatId, options) {
        const ephemeralExpiration = this.host.getEphemeralExpiration(chatId);
        if (ephemeralExpiration === undefined) {
            return options;
        }
        return { ...options, ephemeralExpiration };
    }
    previewSafe(content) {
        if (!('text' in content) || 'linkPreview' in content)
            return content;
        return { ...content, linkPreview: null };
    }
    previewSafeOptions(content, options) {
        if (!('text' in content))
            return options;
        return {
            ...(options ?? {}),
            getUrlInfo: (text) => (0, safe_link_preview_1.generateSafeLinkPreview)(text, { sessionProxyUrl: this.host.sessionProxyUrl() }),
        };
    }
    async sendContent(chatId, content, options, expected, extra = {}) {
        if (expected)
            this.sock(expected);
        const b = await this.host.loadLib();
        if (expected)
            this.sock(expected);
        const jid = extra.route?.jid ?? (await this.toDeliverableJid(chatId, expected));
        const safe = typeof content === 'function' ? async () => this.previewSafe(await content()) : this.previewSafe(content);
        const ephemeral = this.withEphemeral(jid, options);
        const merged = typeof safe === 'function' ? ephemeral : this.previewSafeOptions(safe, ephemeral);
        const renamed = { ...extra.route?.renamed };
        const sent = await this.send(jid, safe, merged, expected, true, renamed, extra.route !== undefined);
        if (sent) {
            extra.onSent?.(sent, { jid: renamed.to ?? jid, renamed });
            void this.host.putStoredMessage(sent)?.catch(err => this.host.logger.warn('Failed to persist sent message to store', {
                error: err instanceof Error ? err.message : String(err),
            }));
            let type;
            let contentType;
            try {
                if (sent.message) {
                    const normalized = b.normalizeMessageContent(sent.message) ?? sent.message;
                    contentType = b.getContentType(normalized);
                    type = (0, baileys_message_mapper_1.mapBaileysMessageType)(contentType, normalized.audioMessage?.ptt === true, (0, baileys_message_mapper_1.isBaileysCatalogShare)(normalized));
                }
            }
            catch (error) {
                this.host.logger.warn('Failed to classify sent message preview', { error: String(error) });
            }
            if (!contentType || !baileys_message_mapper_1.BAILEYS_NON_CONTENT_TYPES.has(contentType)) {
                this.host.recordMessage(sent, type);
                void this.emitOwnSendEcho(sent, extra.album);
            }
            this.confirmLidAfterSend(renamed.phone ?? chatId, renamed.jid ?? jid, expected);
        }
        return {
            id: sent?.key?.id ?? '',
            timestamp: this.host.toUnixSeconds(sent?.messageTimestamp),
            ...(renamed.phone ? { resolvedChatId: renamed.phone } : {}),
            ...this.deliveredChat(chatId, renamed.to ?? jid),
        };
    }
    deliveredChat(chatId, jid) {
        const engineChatId = this.host.toNeutralJid(jid);
        return engineChatId === this.host.toNeutralJid(chatId) ? {} : { engineChatId };
    }
    async send(jid, content, options, expected, applyEphemeral = false, renamed, recipientChecked = false) {
        const sock = this.sock(expected);
        const recipient = (0, wa_id_1.parseWaId)(jid);
        if (recipient.kind === 'unknown' && !recipient.userPart && jid.includes('@')) {
            throw (0, engine_not_sent_error_1.markNothingSent)(new common_1.BadRequestException(`Recipient ${jid} is not a valid WhatsApp id`));
        }
        let numberIdCacheKey;
        let resolvedCacheKey;
        if (recipient.kind === 'user' && !recipientChecked) {
            numberIdCacheKey = (0, wa_id_1.userPart)(this.host.toEngineJid(jid));
            let numberId;
            try {
                numberId = await this.resolveNumberIdCached(jid, sock);
            }
            catch (error) {
                this.sock(sock);
                if (error instanceof engine_not_ready_error_1.EngineNotReadyError)
                    throw (0, engine_not_sent_error_1.markNothingSent)(error);
                throw new engine_not_sent_error_1.EngineNotSentError(`WhatsApp could not check the recipient before send: ${String(error)}`);
            }
            this.sock(sock);
            if (!numberId) {
                throw (0, engine_not_sent_error_1.markNothingSent)(new recipient_unreachable_error_1.RecipientUnreachableError(jid, `WhatsApp reports recipient ${jid} is not registered`));
            }
            const canonical = this.host.toEngineJid(numberId);
            resolvedCacheKey = (0, wa_id_1.userPart)(canonical);
            if (canonical !== jid) {
                jid = await this.toDeliverableJid(numberId, sock);
                if (applyEphemeral)
                    options = this.withEphemeral(jid, options);
                if (renamed && (0, wa_id_1.parseWaId)(numberId).kind === 'user')
                    Object.assign(renamed, { phone: numberId, jid });
                if (renamed)
                    renamed.to = jid;
            }
        }
        const message = typeof content === 'function' ? await content() : content;
        this.sock(sock);
        const mediaUploadTimeoutMs = this.uploadTimeoutMs();
        const sendOptions = {
            ...options,
            upload: uploadBeforeRelay(sock),
            ...(mediaUploadTimeoutMs ? { mediaUploadTimeoutMs } : {}),
        };
        let sent;
        try {
            sent = await sock.sendMessage(jid, message, sendOptions);
        }
        catch (error) {
            if (isInvalidRecipientSendError(error)) {
                if (numberIdCacheKey) {
                    this.numberIdCache.delete(numberIdCacheKey);
                    this.numberIdInFlight.delete(numberIdCacheKey);
                }
                if (resolvedCacheKey && resolvedCacheKey !== numberIdCacheKey) {
                    this.numberIdCache.delete(resolvedCacheKey);
                    this.numberIdInFlight.delete(resolvedCacheKey);
                }
            }
            if (this.host.getSocketOrNull() !== sock)
                throw (0, engine_not_sent_error_1.provesNothingSent)(error)
                    ? (0, engine_not_sent_error_1.markNothingSent)(new engine_not_ready_error_1.EngineNotReadyError())
                    : (0, engine_not_sent_error_1.markOutcomeUnknown)(new engine_not_ready_error_1.EngineNotReadyError('react' in message || 'delete' in message || 'edit' in message || 'pin' in message
                        ? exports.CONNECTION_LOST_DURING_MESSAGE_CHANGE
                        : exports.CONNECTION_LOST_DURING_SEND_MESSAGE));
            throw mapSendRefusal(error);
        }
        if (!('react' in message || 'delete' in message || 'edit' in message))
            this.host.rememberOwnSend(sent?.key?.id);
        return sent;
    }
    async emitOwnSendEcho(sent, album) {
        const onMessageCreate = this.host.getOnMessageCreate();
        if (!onMessageCreate)
            return;
        try {
            const b = await this.host.loadLib();
            if (!sent.message || !sent.key?.remoteJid)
                return;
            const normalizedRoot = b.normalizeMessageContent(sent.message) ?? sent.message;
            const contentType = b.getContentType(normalizedRoot);
            if (!contentType || contentType === 'protocolMessage' || contentType === 'reactionMessage')
                return;
            const neutral = await this.host.mapMessage(sent, contentType, { skipMediaDownload: true });
            onMessageCreate(album ? { ...neutral, album } : neutral);
        }
        catch (err) {
            this.host.logger.warn('Failed to emit own-send echo', {
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    async quoteOption(quotedMessageId, expected) {
        if (!quotedMessageId)
            return undefined;
        if (expected)
            this.sock(expected);
        const quoted = await this.requireStored(quotedMessageId);
        if (expected)
            this.sock(expected);
        return { quoted };
    }
    async requireStored(messageId, allowDeleted = false) {
        const found = (0, baileys_message_mapper_1.withoutFastRatchetDistribution)(await this.host.getStoredMessage(messageId));
        const deleted = !found?.message || this.host.wasDeletedForEveryone(messageId);
        if (!found?.key || (deleted && !allowDeleted)) {
            throw (0, engine_not_sent_error_1.markNothingSent)(new message_not_found_error_1.MessageNotFoundError(messageId));
        }
        if ((0, baileys_message_mapper_1.isBaileysAlbumHeader)(found.message))
            throw (0, engine_not_sent_error_1.markNothingSent)(new message_not_found_error_1.MessageNotFoundError(messageId));
        const edited = deleted ? undefined : this.host.pendingEditOf(messageId, found.key);
        if (edited === undefined)
            return found;
        const b = await this.host.loadLib();
        const copy = JSON.parse(JSON.stringify(found, b.BufferJSON.replacer), b.BufferJSON.reviver);
        const content = b.normalizeMessageContent(copy.message ?? undefined);
        if (content)
            (0, baileys_message_mapper_1.setBaileysText)(content, edited);
        return copy;
    }
    async changeStored(messageId, changeId, change, kept) {
        try {
            await this.host.updateStoredMessage(messageId, change);
        }
        catch (err) {
            if ((0, recovery_queue_1.isDatabaseUnavailable)(err) && this.host.keepStoredChange) {
                this.host.logger.warn('Keeping an edit or delete of a stored copy, to apply it once the store answers', {
                    msgId: messageId,
                    kind: kept.kind,
                    error: err instanceof Error ? err.message : String(err),
                    action: 'baileys_copy_change_kept',
                });
                return this.host.keepStoredChange(messageId, changeId || `${messageId}:${kept.kind}`, kept);
            }
            this.host.logger.warn('Failed to apply an edit or delete to the message store', {
                msgId: messageId,
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    async assertStoredInChat(target, chatId, messageId, socket) {
        this.sock(socket);
        const persisted = await (0, baileys_message_mapper_1.storedKeyInChatPersisted)(target.key, chatId, this.host.findPersistedLidPhone?.bind(this.host));
        this.sock(socket);
        if (persisted)
            return;
        const requested = (0, wa_id_1.parseWaId)(chatId);
        const stored = (0, wa_id_1.parseWaId)((0, baileys_message_mapper_1.baileysChatJid)(target.key.remoteJid ?? '', target.key.participant, target.key.fromMe === true));
        if ((requested.kind === 'user' && stored.kind === 'lid') || (requested.kind === 'lid' && stored.kind === 'user')) {
            const phone = requested.kind === 'user' ? requested.userPart : stored.userPart;
            const lid = requested.kind === 'lid' ? requested.userPart : stored.userPart;
            if (typeof socket.executeUSyncQuery === 'function') {
                const library = await this.host.loadLib();
                this.sock(socket);
                let confirmed;
                try {
                    confirmed = await (0, baileys_identity_query_1.queryLidPhone)(socket, library, phone, lid, this.queryBudgetMs);
                }
                catch (error) {
                    this.sock(socket);
                    if (error instanceof engine_transport_error_1.EngineTransportError && !(error instanceof engine_throttled_error_1.EngineThrottledError)) {
                        throw new engine_not_sent_error_1.EngineNotSentError(error.message);
                    }
                    throw (0, engine_not_sent_error_1.markNothingSent)(error);
                }
                this.sock(socket);
                if (confirmed) {
                    this.host.recordLidMapping(`${lid}@lid`, `${phone}@s.whatsapp.net`);
                    return;
                }
            }
        }
        throw (0, engine_not_sent_error_1.markNothingSent)(new message_not_found_error_1.MessageNotFoundError(messageId, chatId));
    }
    async starMessage(chatId, messageId, star) {
        this.host.ensureReady();
        const socket = this.sock();
        const target = await this.requireStored(messageId);
        await this.assertStoredInChat(target, chatId, messageId, socket);
        await this.confirmed(this.sock(socket).chatModify({ star: { messages: [{ id: target.key.id, fromMe: target.key.fromMe ?? false }], star } }, this.host.toEngineJid(target.key.remoteJid ?? chatId)), 'the star change');
    }
    async pinMessage(chatId, messageId, durationSeconds) {
        this.host.ensureReady();
        const socket = this.sock();
        const target = await this.requireStored(messageId);
        await this.assertStoredInChat(target, chatId, messageId, socket);
        const { proto } = await this.host.loadLib();
        await this.send(await this.toDeliverableJid(chatId, socket), {
            pin: target.key,
            type: proto.PinInChat.Type.PIN_FOR_ALL,
            time: durationSeconds,
        }, undefined, socket);
    }
    async unpinMessage(chatId, messageId) {
        this.host.ensureReady();
        const socket = this.sock();
        const target = await this.requireStored(messageId);
        await this.assertStoredInChat(target, chatId, messageId, socket);
        const { proto } = await this.host.loadLib();
        await this.send(await this.toDeliverableJid(chatId, socket), {
            pin: target.key,
            type: proto.PinInChat.Type.UNPIN_FOR_ALL,
        }, undefined, socket);
    }
}
exports.BaileysMessaging = BaileysMessaging;
//# sourceMappingURL=baileys-messaging.js.map