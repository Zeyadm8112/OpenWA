"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.MessageSendService = exports.DEFAULT_TEMPLATE_RENDER_MAX_CHARS = void 0;
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const engine_send_failure_1 = require("../../common/errors/engine-send-failure");
const engine_not_sent_error_1 = require("../../common/errors/engine-not-sent.error");
const run_idempotent_send_1 = require("./idempotency/run-idempotent-send");
const message_metadata_1 = require("./message-metadata");
const typeorm_1 = require("@nestjs/typeorm");
const typeorm_2 = require("typeorm");
const session_service_1 = require("../session/session.service");
const message_projector_service_1 = require("../session/message-projector.service");
const engine_registry_service_1 = require("../../engine/engine-registry.service");
const album_partial_send_error_1 = require("./album-partial-send.error");
const media_cap_util_1 = require("./media-cap.util");
const client_facing_ssrf_error_1 = require("../../common/media/client-facing-ssrf-error");
const load_remote_media_1 = require("../../common/media/load-remote-media");
const media_url_1 = require("../../common/media/media-url");
const message_entity_1 = require("./entities/message.entity");
const hooks_1 = require("../../core/hooks");
const send_pacing_service_1 = require("./send-pacing.service");
const template_service_1 = require("../template/template.service");
const template_render_1 = require("../../common/utils/template-render");
const logger_service_1 = require("../../common/services/logger.service");
const ssrf_guard_1 = require("../../common/security/ssrf-guard");
const feature_flags_1 = require("../../config/feature-flags");
const db_errors_1 = require("../../common/utils/db-errors");
const chat_media_archive_service_1 = require("../chat-media/chat-media-archive.service");
const lid_mapping_store_service_1 = require("../../engine/identity/lid-mapping-store.service");
const jid_candidates_1 = require("../../engine/identity/jid-candidates");
const session_write_scope_1 = require("../../common/utils/session-write-scope");
const message_row_mapper_1 = require("../session/message-row.mapper");
const message_mutation_guard_1 = require("../session/message-mutation-guard");
const engine_chat_of_1 = require("./engine-chat-of");
const recovery_queue_1 = require("../../common/utils/recovery-queue");
const ARCHIVABLE_OUTBOUND_STATUSES = new Set([
    message_entity_1.MessageStatus.SENT,
    message_entity_1.MessageStatus.DELIVERED,
    message_entity_1.MessageStatus.READ,
]);
exports.DEFAULT_TEMPLATE_RENDER_MAX_CHARS = 64 * 1024;
function isUrlPointerMetadata(metadata) {
    const data = metadata?.media?.data;
    return typeof data === 'string' && /^https?:\/\//i.test(data);
}
function addressedRef(filed, engineChatId) {
    return engineChatId && (0, message_mutation_guard_1.provablyDifferent)(filed, engineChatId)
        ? { chatId: engineChatId, direction: message_entity_1.MessageDirection.OUTGOING, addressed: true }
        : undefined;
}
const isSentWrite = (value) => {
    const write = value;
    if (typeof write !== 'object' || write === null || typeof write.sessionId !== 'string')
        return false;
    if (write.kind === 'insert')
        return typeof write.data?.waMessageId === 'string';
    return write.kind === 'update' && typeof write.rowId === 'string' && typeof write.result?.id === 'string';
};
const sentWriteKey = (write) => write.kind === 'insert'
    ? (0, recovery_queue_1.sendRerunKey)(write.sessionId, write.data.waMessageId)
    : write.result.id
        ? (0, recovery_queue_1.sendRerunKey)(write.sessionId, write.result.id)
        : `${write.sessionId}#${write.rowId}`;
const sentPatch = (changed, result, engineRef) => ({
    ...changed,
    ...(result.id ? { waMessageId: result.id } : {}),
    status: message_entity_1.MessageStatus.SENT,
    timestamp: result.timestamp,
    ...(engineRef ? { engineRef } : {}),
});
class SentRerun {
    write;
    since;
    owner;
    lane = 'send';
    sessionId;
    size;
    constructor(write, since, owner) {
        this.write = write;
        this.since = since;
        this.owner = owner;
        this.sessionId = write.sessionId;
        this.size = JSON.stringify(write).length;
    }
    bytes() {
        return this.size;
    }
    ageCapped() {
        return true;
    }
    insertsMessages() {
        return this.write.kind === 'insert';
    }
    retry() {
        return this.owner.rerunSentWrite(this.write, this.since);
    }
    lost(reason) {
        this.owner.sentWriteGone(this.write, reason);
    }
    dropped() {
        this.owner.sentWriteGone(this.write);
    }
}
function assertOnePreviewChoice(dto) {
    if (dto.linkPreview === false && dto.customLinkPreview) {
        throw new common_1.BadRequestException('linkPreview: false cannot be combined with customLinkPreview');
    }
}
let MessageSendService = class MessageSendService {
    messageRepository;
    sessionService;
    engines;
    hookManager;
    templateService;
    pacing;
    configService;
    chatMediaArchive;
    lidMappingStore;
    messageProjector;
    logger = (0, logger_service_1.createLogger)('MessageSend');
    recovery;
    rerunRows = new Set();
    constructor(messageRepository, sessionService, engines, hookManager, templateService, pacing, configService, chatMediaArchive, lidMappingStore, messageProjector) {
        this.messageRepository = messageRepository;
        this.sessionService = sessionService;
        this.engines = engines;
        this.hookManager = hookManager;
        this.templateService = templateService;
        this.pacing = pacing;
        this.configService = configService;
        this.chatMediaArchive = chatMediaArchive;
        this.lidMappingStore = lidMappingStore;
        this.messageProjector = messageProjector;
        this.recovery = this.messageProjector?.recoveryQueue?.();
        this.recovery?.register('send', {
            encode: record => ({ since: record.since, write: record.write }),
            decode: (_key, value) => {
                const kept = value;
                if (typeof kept?.since !== 'number' || !isSentWrite(kept.write))
                    return undefined;
                return this.sentRerun(kept.write, kept.since);
            },
        });
    }
    sendText(sessionId, dto) {
        return this.sendTextInternal(sessionId, dto, this.isInitiatedDuringMessageSent());
    }
    isInitiatedDuringMessageSent() {
        return this.hookManager?.isEventInFlight?.('message:sent') === true;
    }
    async runEngineSend(sessionId, initiatedDuringMessageSent, invoke) {
        await (0, run_idempotent_send_1.handOverSend)();
        if (!initiatedDuringMessageSent) {
            return invoke();
        }
        const release = this.hookManager?.beginEchoOriginSend?.(sessionId);
        try {
            const result = await invoke();
            if ('id' in result && result.id) {
                this.hookManager?.markEchoOrigin?.(sessionId, result.id);
            }
            return result;
        }
        finally {
            release?.();
        }
    }
    async sendTextInternal(sessionId, dto, initiatedDuringMessageSent) {
        assertOnePreviewChoice(dto);
        const { message, finalDto, engine, prepared: customPreview, sessionLinkPreview, } = await this.applySendingGate(sessionId, 'text', dto, finalDto => ({
            chatId: finalDto.chatId,
            body: finalDto.text,
            type: 'text',
            quotedMessageId: finalDto.quotedMessageId,
        }), (d) => {
            assertOnePreviewChoice(d);
            return this.buildCustomPreview(d.customLinkPreview);
        }, initiatedDuringMessageSent);
        await this.simulateTypingIfEnabled(engine, finalDto.chatId, finalDto.text);
        const requested = typeof finalDto.linkPreview === 'boolean' ? finalDto.linkPreview : undefined;
        const linkPreview = requested ?? (customPreview ? undefined : sessionLinkPreview);
        let result;
        try {
            const { quotedMessageId } = finalDto;
            result = await this.runEngineSend(sessionId, initiatedDuringMessageSent, () => {
                if (linkPreview !== undefined || customPreview || quotedMessageId) {
                    return engine.sendTextMessage(finalDto.chatId, finalDto.text, finalDto.mentions, {
                        ...(linkPreview === undefined ? {} : { linkPreview }),
                        ...(customPreview ? { customPreview } : {}),
                        ...(quotedMessageId ? { quotedMessageId } : {}),
                    });
                }
                if (finalDto.mentions?.length) {
                    return engine.sendTextMessage(finalDto.chatId, finalDto.text, finalDto.mentions);
                }
                return engine.sendTextMessage(finalDto.chatId, finalDto.text);
            });
        }
        catch (error) {
            return this.failSend(sessionId, 'text', message, finalDto, error);
        }
        return this.persistSentState(message, result);
    }
    async applySendingGate(sessionId, type, input, buildPending, prepare, initiatedDuringMessageSentOverride) {
        const initiatedDuringMessageSent = initiatedDuringMessageSentOverride ?? this.isInitiatedDuringMessageSent();
        const target = input;
        const lifetime = (0, session_write_scope_1.captureSessionWrites)(this.messageRepository.manager?.connection ?? this.messageRepository, sessionId);
        let release;
        let persisted = false;
        try {
            release = await this.pacing.assertSendAllowed(sessionId, target.chatId ?? target.toChatId, {
                whilePreparing: true,
            });
            if (release)
                lifetime.onRetire(release);
            lifetime.assertCurrent();
            const finalDto = await (0, hooks_1.applySendingGate)(this.hookManager, sessionId, type, input, 'MessageService');
            lifetime.assertCurrent();
            const engine = this.getEngine(sessionId);
            const prepared = prepare?.(finalDto);
            let sessionLinkPreview;
            const message = await this.saveOutgoingMessage(sessionId, await buildPending(finalDto, prepared), lifetime, config => {
                sessionLinkPreview = (0, session_service_1.linkPreviewDefault)(config) ?? undefined;
            });
            lifetime.assertCurrent();
            persisted = true;
            return { finalDto, engine, prepared, message, sessionLinkPreview, initiatedDuringMessageSent };
        }
        catch (error) {
            throw (0, engine_not_sent_error_1.markNothingSent)(error);
        }
        finally {
            release?.(persisted);
            lifetime.close();
        }
    }
    async failSend(sessionId, type, message, input, error) {
        if ((0, run_idempotent_send_1.isHandOverRefusal)(error)) {
            await this.saveFailedMessage(message).catch(() => undefined);
            throw error;
        }
        try {
            await this.reportSendFailure(sessionId, type, error, input, message.chatId, message);
            throw (0, client_facing_ssrf_error_1.clientFacingSsrfError)(error);
        }
        catch (failure) {
            throw (0, engine_send_failure_1.markEngineSendFailure)(failure);
        }
    }
    async reportSendFailure(sessionId, type, error, input, chatId, row) {
        if ((0, send_pacing_service_1.countsTowardSendBreaker)(error)) {
            this.pacing.recordSendFailure(sessionId);
            this.logger.warn(`Send failed in the engine (${type})`, {
                sessionId,
                chatId,
                messageId: row?.id,
                error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
                ...(error instanceof Error && error.cause instanceof Error ? { cause: error.cause.message } : {}),
            });
        }
        if (row)
            await this.saveFailedMessage(row);
        const hookError = error instanceof ssrf_guard_1.SsrfBlockedError
            ? ssrf_guard_1.SSRF_BLOCKED_CLIENT_MESSAGE
            : error instanceof Error
                ? error.message
                : String(error);
        await this.hookManager.execute('message:failed', { sessionId, error: hookError, input, type }, { sessionId, source: 'MessageService' });
    }
    async sendTemplate(sessionId, dto) {
        const initiatedDuringMessageSent = this.isInitiatedDuringMessageSent();
        const template = await this.templateService
            .resolve(sessionId, {
            templateId: dto.templateId,
            templateName: dto.templateName,
        })
            .catch((error) => {
            throw (0, engine_not_sent_error_1.markNothingSent)(error);
        });
        const vars = dto.vars ?? {};
        const parts = [template.header, template.body, template.footer].filter((segment) => segment != null && segment.length > 0);
        const separator = '\n\n';
        const maxChars = this.configService?.get('template.renderMaxChars', exports.DEFAULT_TEMPLATE_RENDER_MAX_CHARS) ??
            exports.DEFAULT_TEMPLATE_RENDER_MAX_CHARS;
        let rendered;
        try {
            const length = parts.reduce((sum, part) => sum + (0, template_render_1.renderedLength)(part, vars), 0) +
                separator.length * Math.max(0, parts.length - 1);
            if (length > maxChars) {
                throw new common_1.BadRequestException(`Rendered template is ${length} characters, over the ${maxChars}-character limit`);
            }
            rendered = parts.map(part => (0, template_render_1.renderTemplate)(part, vars));
        }
        catch (error) {
            if (error instanceof template_render_1.TemplateRenderError)
                throw new common_1.BadRequestException(error.message);
            throw error;
        }
        if (rendered.every(part => !part))
            throw new common_1.BadRequestException('Rendered template is empty');
        const text = rendered.join(separator);
        return this.sendTextInternal(sessionId, {
            chatId: dto.chatId,
            text,
            mentions: dto.mentions,
            linkPreview: dto.linkPreview,
        }, initiatedDuringMessageSent);
    }
    async sendAlbum(sessionId, dto) {
        const initiatedDuringMessageSent = this.isInitiatedDuringMessageSent();
        const lifetime = (0, session_write_scope_1.captureSessionWrites)(this.messageRepository.manager?.connection ?? this.messageRepository, sessionId);
        const admissions = [];
        const spend = (index) => {
            admissions[index]?.(true);
            admissions[index] = undefined;
        };
        try {
            const gated = await this.gateAlbum(sessionId, dto, lifetime, admissions).catch((error) => {
                throw (0, engine_not_sent_error_1.markNothingSent)(error);
            });
            return await this.deliverAlbum(sessionId, dto.chatId, gated, lifetime, spend, initiatedDuringMessageSent);
        }
        finally {
            for (const release of admissions)
                release?.(false);
            lifetime.close();
        }
    }
    async gateAlbum(sessionId, dto, lifetime, admissions) {
        for (const index of dto.items.keys()) {
            const release = await this.pacing.assertSendAllowed(sessionId, dto.chatId, { whilePreparing: true });
            admissions[index] = release;
            if (release)
                lifetime.onRetire(release);
            lifetime.assertCurrent();
        }
        const inputs = [];
        for (const item of dto.items) {
            const input = { ...item, chatId: dto.chatId };
            inputs.push(await (0, hooks_1.applySendingGate)(this.hookManager, sessionId, 'image', input, 'MessageService'));
            lifetime.assertCurrent();
        }
        const engine = this.getEngine(sessionId);
        return { engine, photos: inputs.map(input => ({ input, media: this.buildMediaInput(input) })) };
    }
    async deliverAlbum(sessionId, chatId, { engine, photos }, lifetime, spend, initiatedDuringMessageSent) {
        const state = { sent: [] };
        const messages = [];
        let releaseEcho;
        const progress = {
            beforeTile: async (index, albumId) => {
                state.albumId = albumId;
                const { input, media } = photos[index];
                releaseEcho = initiatedDuringMessageSent ? this.hookManager?.beginEchoOriginSend?.(sessionId) : undefined;
                try {
                    state.row = await this.saveOutgoingMessage(sessionId, {
                        chatId,
                        body: input.caption || '',
                        type: 'image',
                        metadata: {
                            media: { mimetype: input.mimetype, filename: input.filename, data: media.data },
                            album: { id: albumId, index },
                        },
                    }, lifetime);
                    lifetime.assertCurrent();
                }
                catch (error) {
                    state.rowRefused = true;
                    throw error;
                }
                spend(index);
            },
            tileSent: async (index, result) => {
                if (releaseEcho) {
                    this.hookManager?.markEchoOrigin?.(sessionId, result.id);
                    releaseEcho();
                    releaseEcho = undefined;
                }
                const row = state.row;
                state.row = undefined;
                state.sent.push({ index, messageId: result.id });
                messages.push(await this.persistSentState(row, result));
            },
        };
        try {
            const media = photos.map(photo => photo.media);
            const { albumId } = await this.runEngineSend(sessionId, false, () => engine.sendAlbumMessage(chatId, media, progress));
            return { albumId, messages };
        }
        catch (error) {
            return await this.failAlbum(sessionId, chatId, photos, state, error);
        }
        finally {
            releaseEcho?.();
        }
    }
    async failAlbum(sessionId, chatId, photos, { albumId, row, rowRefused, sent }, error) {
        if ((0, run_idempotent_send_1.isHandOverRefusal)(error))
            throw error;
        if (albumId === undefined) {
            try {
                const input = { chatId, items: photos.map(photo => photo.input) };
                await this.reportSendFailure(sessionId, 'album', error, input, chatId);
                throw (0, client_facing_ssrf_error_1.clientFacingSsrfError)(error);
            }
            catch (failure) {
                throw (0, engine_send_failure_1.markEngineSendFailure)(failure);
            }
        }
        this.logger.warn('An album failed after its header went out', {
            sessionId,
            chatId,
            albumId,
            sent: sent.length,
            of: photos.length,
            error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
        });
        if (!rowRefused) {
            await this.reportSendFailure(sessionId, 'image', error, photos[sent.length]?.input, chatId, row).catch((reportError) => this.logger.warn('Could not record a failed album photo', { sessionId, error: String(reportError) }));
        }
        throw (0, engine_send_failure_1.markEngineSendFailure)(new album_partial_send_error_1.AlbumPartialSendError(albumId, sent, photos.length));
    }
    async sendImage(sessionId, dto) {
        const { message, finalDto, engine, prepared: media, initiatedDuringMessageSent, } = await this.applySendingGate(sessionId, 'image', dto, (finalDto, media) => ({
            chatId: finalDto.chatId,
            body: finalDto.caption || '',
            type: 'image',
            quotedMessageId: finalDto.quotedMessageId,
            metadata: {
                media: { mimetype: finalDto.mimetype, filename: finalDto.filename, data: media.data },
            },
        }), (d) => this.buildMediaInput(d));
        let result;
        try {
            result = await this.runEngineSend(sessionId, initiatedDuringMessageSent, () => engine.sendImageMessage(finalDto.chatId, media));
        }
        catch (error) {
            return this.failSend(sessionId, 'image', message, finalDto, error);
        }
        return this.persistSentState(message, result);
    }
    async sendVideo(sessionId, dto) {
        const { message, finalDto, engine, prepared: media, initiatedDuringMessageSent, } = await this.applySendingGate(sessionId, 'video', dto, (finalDto, media) => ({
            chatId: finalDto.chatId,
            body: finalDto.caption || '',
            type: 'video',
            quotedMessageId: finalDto.quotedMessageId,
            metadata: {
                media: { mimetype: finalDto.mimetype, filename: finalDto.filename, data: media.data },
            },
        }), (d) => this.buildMediaInput(d));
        let result;
        try {
            result = await this.runEngineSend(sessionId, initiatedDuringMessageSent, () => engine.sendVideoMessage(finalDto.chatId, media));
        }
        catch (error) {
            return this.failSend(sessionId, 'video', message, finalDto, error);
        }
        return this.persistSentState(message, result);
    }
    async sendAudio(sessionId, dto) {
        const { message, finalDto, engine, prepared: { media }, initiatedDuringMessageSent, } = await this.applySendingGate(sessionId, dto.ptt ? 'voice' : 'audio', dto, (finalDto, { audioDto, media }) => ({
            chatId: finalDto.chatId,
            type: finalDto.ptt ? 'voice' : 'audio',
            metadata: {
                media: { mimetype: audioDto.mimetype, filename: finalDto.filename, data: media.data },
            },
            quotedMessageId: finalDto.quotedMessageId,
        }), (gated) => {
            const audioDto = gated.ptt && !gated.mimetype ? { ...gated, mimetype: 'audio/ogg; codecs=opus' } : gated;
            const media = this.buildMediaInput(audioDto);
            media.ptt = gated.ptt;
            return { audioDto, media };
        });
        let result;
        try {
            result = await this.runEngineSend(sessionId, initiatedDuringMessageSent, () => engine.sendAudioMessage(finalDto.chatId, media));
        }
        catch (error) {
            return this.failSend(sessionId, finalDto.ptt ? 'voice' : 'audio', message, finalDto, error);
        }
        return this.persistSentState(message, result);
    }
    async sendDocument(sessionId, dto) {
        const { message, finalDto, engine, prepared: media, initiatedDuringMessageSent, } = await this.applySendingGate(sessionId, 'document', dto, (finalDto, media) => ({
            chatId: finalDto.chatId,
            body: finalDto.caption || finalDto.filename || '',
            type: 'document',
            quotedMessageId: finalDto.quotedMessageId,
            metadata: {
                media: { mimetype: finalDto.mimetype, filename: finalDto.filename, data: media.data },
            },
        }), (d) => this.buildMediaInput(d));
        let result;
        try {
            result = await this.runEngineSend(sessionId, initiatedDuringMessageSent, () => engine.sendDocumentMessage(finalDto.chatId, media));
        }
        catch (error) {
            return this.failSend(sessionId, 'document', message, finalDto, error);
        }
        return this.persistSentState(message, result);
    }
    async sendLocation(sessionId, dto) {
        const { message, finalDto, engine, initiatedDuringMessageSent } = await this.applySendingGate(sessionId, 'location', dto, finalDto => ({
            chatId: finalDto.chatId,
            body: `📍 ${finalDto.description || 'Location'}`,
            type: 'location',
            quotedMessageId: finalDto.quotedMessageId,
        }));
        let result;
        try {
            result = await this.runEngineSend(sessionId, initiatedDuringMessageSent, () => engine.sendLocationMessage(finalDto.chatId, {
                latitude: finalDto.latitude,
                longitude: finalDto.longitude,
                description: finalDto.description,
                address: finalDto.address,
                quotedMessageId: finalDto.quotedMessageId,
            }));
        }
        catch (error) {
            return this.failSend(sessionId, 'location', message, finalDto, error);
        }
        return this.persistSentState(message, result);
    }
    async sendContact(sessionId, dto) {
        const { message, finalDto, engine, initiatedDuringMessageSent } = await this.applySendingGate(sessionId, 'contact', dto, finalDto => ({
            chatId: finalDto.chatId,
            body: `📇 ${finalDto.contactName}`,
            type: 'contact',
            quotedMessageId: finalDto.quotedMessageId,
        }));
        let result;
        try {
            result = await this.runEngineSend(sessionId, initiatedDuringMessageSent, () => engine.sendContactMessage(finalDto.chatId, {
                name: finalDto.contactName,
                number: finalDto.contactNumber,
                quotedMessageId: finalDto.quotedMessageId,
            }));
        }
        catch (error) {
            return this.failSend(sessionId, 'contact', message, finalDto, error);
        }
        return this.persistSentState(message, result);
    }
    async sendPoll(sessionId, dto) {
        const { message, finalDto, engine, initiatedDuringMessageSent } = await this.applySendingGate(sessionId, 'poll', dto, finalDto => ({
            chatId: finalDto.chatId,
            body: `📊 ${finalDto.name}`,
            type: 'poll',
            metadata: {
                poll: {
                    name: finalDto.name,
                    options: [...finalDto.options],
                    allowMultipleAnswers: finalDto.allowMultipleAnswers === true,
                },
            },
            quotedMessageId: finalDto.quotedMessageId,
        }));
        let result;
        try {
            result = await this.runEngineSend(sessionId, initiatedDuringMessageSent, () => engine.sendPollMessage(finalDto.chatId, {
                name: finalDto.name,
                options: finalDto.options,
                allowMultipleAnswers: finalDto.allowMultipleAnswers === true,
                quotedMessageId: finalDto.quotedMessageId,
            }));
        }
        catch (error) {
            return this.failSend(sessionId, 'poll', message, finalDto, error);
        }
        return this.persistSentState(message, result);
    }
    async sendSticker(sessionId, dto) {
        const { message, finalDto, engine, prepared: media, initiatedDuringMessageSent, } = await this.applySendingGate(sessionId, 'sticker', dto, (finalDto, media) => ({
            chatId: finalDto.chatId,
            type: 'sticker',
            quotedMessageId: finalDto.quotedMessageId,
            metadata: {
                media: { mimetype: finalDto.mimetype, filename: finalDto.filename, data: media.data },
            },
        }), (d) => this.buildMediaInput(d));
        let result;
        try {
            result = await this.runEngineSend(sessionId, initiatedDuringMessageSent, () => engine.sendStickerMessage(finalDto.chatId, media));
        }
        catch (error) {
            return this.failSend(sessionId, 'sticker', message, finalDto, error);
        }
        return this.persistSentState(message, result);
    }
    async reply(sessionId, dto) {
        const { message, finalDto, engine, initiatedDuringMessageSent } = await this.applySendingGate(sessionId, 'reply', dto, async (finalDto) => {
            const quotedBody = await this.resolveQuotedBody(sessionId, finalDto.quotedMessageId, finalDto.chatId);
            return {
                chatId: finalDto.chatId,
                body: finalDto.text,
                type: 'text',
                metadata: {
                    quotedMessage: { id: finalDto.quotedMessageId, body: quotedBody },
                },
            };
        });
        const quotedChatId = await this.engineChatOf(sessionId, finalDto.chatId, finalDto.quotedMessageId);
        let result;
        try {
            result = await this.runEngineSend(sessionId, initiatedDuringMessageSent, () => quotedChatId !== finalDto.chatId
                ? engine.replyToMessage(finalDto.chatId, finalDto.quotedMessageId, finalDto.text, finalDto.mentions, {
                    quotedChatId,
                })
                : finalDto.mentions?.length
                    ? engine.replyToMessage(finalDto.chatId, finalDto.quotedMessageId, finalDto.text, finalDto.mentions)
                    : engine.replyToMessage(finalDto.chatId, finalDto.quotedMessageId, finalDto.text));
        }
        catch (error) {
            return this.failSend(sessionId, 'reply', message, finalDto, error);
        }
        return this.persistSentState(message, result);
    }
    async clickButton(sessionId, dto) {
        const { message, finalDto, engine, initiatedDuringMessageSent } = await this.applySendingGate(sessionId, 'click-button', dto, async (finalDto) => {
            const promptBody = await this.resolveQuotedBody(sessionId, finalDto.messageId, finalDto.chatId);
            return {
                chatId: finalDto.chatId,
                body: finalDto.text || finalDto.buttonId,
                type: 'text',
                metadata: {
                    quotedMessage: { id: finalDto.messageId, body: promptBody },
                    button: { id: finalDto.buttonId, text: finalDto.text },
                },
            };
        });
        let result;
        try {
            result = await this.runEngineSend(sessionId, initiatedDuringMessageSent, () => engine.clickButton(finalDto.chatId, finalDto.messageId, finalDto.buttonId, finalDto.text));
        }
        catch (error) {
            return this.failSend(sessionId, 'click-button', message, finalDto, error);
        }
        if (result.body) {
            message.body = result.body;
            message.metadata = {
                ...(message.metadata ?? {}),
                button: { id: finalDto.buttonId, text: result.body },
            };
        }
        return this.persistSentState(message, result, result.body
            ? { body: result.body, metadata: message.metadata }
            : undefined);
    }
    async forward(sessionId, dto) {
        const { message, finalDto, engine, initiatedDuringMessageSent } = await this.applySendingGate(sessionId, 'forward', dto, async (finalDto) => ({
            chatId: finalDto.toChatId,
            ...((await this.storedForwardContent(sessionId, finalDto.fromChatId, finalDto.messageId)) ?? {
                body: '[Forwarded]',
                type: 'forward',
            }),
        }));
        const fromChatId = await this.engineChatOf(sessionId, finalDto.fromChatId, finalDto.messageId);
        let result;
        try {
            result = await this.runEngineSend(sessionId, initiatedDuringMessageSent, () => engine.forwardMessage(fromChatId, finalDto.toChatId, finalDto.messageId));
        }
        catch (error) {
            return this.failSend(sessionId, 'forward', message, finalDto, error);
        }
        return this.persistSentState(message, result);
    }
    engineChatOf(sessionId, chatId, messageId) {
        const store = this.lidMappingStore;
        return (0, engine_chat_of_1.engineChatOf)(this.messageRepository, sessionId, chatId, messageId, id => (0, jid_candidates_1.resolveJidCandidates)(id, store && {
            resolveLid: lid => store.findPhoneForLid(lid),
            lidsForPhone: phone => store.findLidsForPhone(phone),
        }));
    }
    async resolveQuotedBody(sessionId, quotedMessageId, chatId) {
        try {
            const store = this.lidMappingStore;
            const expanded = chatId
                ? await (0, jid_candidates_1.resolveJidCandidates)(chatId, store && {
                    resolveLid: lid => store.findPhoneForLid(lid),
                    lidsForPhone: phone => store.findLidsForPhone(phone),
                })
                : [];
            const inFlight = this.messageProjector?.inFlightInbound(sessionId, quotedMessageId);
            if (inFlight && (!chatId || inFlight.chatId === chatId || expanded.includes(inFlight.chatId))) {
                return typeof inFlight.body === 'string' ? inFlight.body : '';
            }
            const quoted = await this.messageRepository.findOne({
                where: chatId
                    ? { sessionId, chatId: (0, typeorm_2.In)([...new Set([chatId, ...expanded])]), waMessageId: quotedMessageId }
                    : { sessionId, waMessageId: quotedMessageId },
            });
            return quoted?.body || '';
        }
        catch (err) {
            this.logger.warn(`Failed to resolve quoted message ${quotedMessageId}`, { error: String(err) });
            return '';
        }
    }
    async storedForwardContent(sessionId, fromChatId, messageId) {
        try {
            const store = this.lidMappingStore;
            const expanded = await (0, jid_candidates_1.resolveJidCandidates)(fromChatId, store && {
                resolveLid: lid => store.findPhoneForLid(lid),
                lidsForPhone: phone => store.findLidsForPhone(phone),
            });
            const source = await this.messageRepository.findOne({
                where: { sessionId, chatId: (0, typeorm_2.In)([...new Set([fromChatId, ...expanded])]), waMessageId: messageId },
            });
            if (!source || source.type === 'revoked')
                return undefined;
            const { media, poll } = (source.metadata ?? {});
            let copied = typeof media?.data === 'string' && media.data ? media : undefined;
            if (!copied && message_row_mapper_1.MEDIA_MESSAGE_TYPES.has(source.type)) {
                const { data, archived, ...kept } = media ?? {};
                copied = { ...message_row_mapper_1.OMITTED_MEDIA, ...kept, omitted: true };
            }
            const metadata = { ...(copied ? { media: copied } : {}), ...(poll ? { poll } : {}) };
            return { type: source.type, body: source.body, metadata: Object.keys(metadata).length ? metadata : undefined };
        }
        catch (err) {
            this.logger.warn(`Failed to read forwarded message ${messageId}`, { error: String(err) });
            return undefined;
        }
    }
    async saveOutgoingMessage(sessionId, data, lifetime, onSessionConfig) {
        try {
            return await this.storeOutgoing(sessionId, data, lifetime, onSessionConfig);
        }
        catch (error) {
            if (data.waMessageId && data.status === message_entity_1.MessageStatus.SENT && !(error instanceof common_1.NotFoundException)) {
                this.keepSentWrite({ kind: 'insert', sessionId, data }, error);
            }
            throw error;
        }
    }
    async storeOutgoing(sessionId, data, lifetime, onSessionConfig) {
        const scope = lifetime ?? (0, session_write_scope_1.captureSessionWrites)(this.messageRepository.manager?.connection ?? this.messageRepository, sessionId);
        try {
            const session = await this.sessionService.findOne(sessionId);
            onSessionConfig?.(session?.config);
            const quotedMessage = data.quotedMessageId
                ? { id: data.quotedMessageId, body: await this.resolveQuotedBody(sessionId, data.quotedMessageId) }
                : undefined;
            const chatId = data.resolvedChatId ?? data.chatId;
            if (data.resolvedChatId)
                this.pacing.rememberResolvedNumber(sessionId, data.chatId, data.resolvedChatId);
            const engineRef = data.waMessageId ? addressedRef(chatId, data.engineChatId) : undefined;
            const message = this.messageRepository.create({
                sessionId,
                waMessageId: data.waMessageId || undefined,
                chatId,
                from: session?.phone ? `${session.phone}@c.us` : 'me',
                to: chatId,
                body: data.body,
                type: data.type,
                direction: message_entity_1.MessageDirection.OUTGOING,
                timestamp: data.timestamp,
                status: data.status ?? message_entity_1.MessageStatus.PENDING,
                metadata: quotedMessage ? { ...data.metadata, quotedMessage } : data.metadata,
                engineRef,
                ...(data.createdAt ? { createdAt: data.createdAt } : {}),
            });
            const saved = await scope
                .write(() => this.messageRepository.save(message, { transaction: false }))
                .catch(async (err) => {
                const waMessageId = message.waMessageId;
                if (!waMessageId || !(0, db_errors_1.isUniqueViolation)(err))
                    throw err;
                const twin = await scope.write(() => this.messageRepository.save(this.messageRepository.create({ ...message, waMessageId: undefined, echoOf: waMessageId }), { transaction: false }));
                return (await this.settleEchoTwin({ ...twin, echoOf: waMessageId })) ?? twin;
            });
            this.emitPersisted(sessionId, saved);
            return saved;
        }
        finally {
            if (!lifetime)
                scope.close();
        }
    }
    emitPersisted(sessionId, message) {
        const { engineRef, echoOf, ...row } = message;
        void this.hookManager
            .execute('message:persisted', { sessionId, message: row }, { sessionId, source: 'MessageService' })
            .catch(() => undefined);
        if (ARCHIVABLE_OUTBOUND_STATUSES.has(message.status) && this.archiveOutboundEnabled) {
            void this.chatMediaArchive?.archive(message).catch(() => undefined);
        }
    }
    get archiveOutboundEnabled() {
        return this.configService?.get('chatMedia.archiveOutbound', false) === true;
    }
    async saveFailedMessage(message) {
        const media = message.metadata?.media;
        if (media) {
            delete media.data;
        }
        message.status = message_entity_1.MessageStatus.FAILED;
        const result = await this.messageRepository.update({ id: message.id, sessionId: message.sessionId }, {
            status: message_entity_1.MessageStatus.FAILED,
            metadata: message.metadata,
        });
        if (!result.affected)
            return;
        this.emitPersisted(message.sessionId, message);
    }
    async persistSentState(message, result, changed = {}) {
        this.pacing.recordSendSuccess(message.sessionId);
        if (result.id)
            message.waMessageId = result.id;
        message.status = message_entity_1.MessageStatus.SENT;
        message.timestamp = result.timestamp;
        const resolved = result.resolvedChatId ? { chatId: result.resolvedChatId, to: result.resolvedChatId } : {};
        if (result.resolvedChatId) {
            this.pacing.rememberResolvedNumber(message.sessionId, message.chatId, result.resolvedChatId);
        }
        Object.assign(message, resolved);
        changed = { ...changed, ...resolved };
        const engineRef = addressedRef(message.chatId, result.engineChatId);
        let reaped = false;
        const rerun = (error) => this.keepSentWrite({
            kind: 'update',
            sessionId: message.sessionId,
            rowId: message.id,
            result: { id: result.id, timestamp: result.timestamp },
            changed: reaped
                ? { ...changed, metadata: message.metadata }
                : changed,
            engineRef,
        }, error);
        try {
            const sent = sentPatch(changed, result, engineRef);
            let updated = await this.messageRepository.update({ id: message.id, sessionId: message.sessionId, status: message_entity_1.MessageStatus.PENDING }, sent);
            if (!updated.affected) {
                reaped = true;
                updated = await this.messageRepository.update({ id: message.id, sessionId: message.sessionId }, { ...sent, metadata: message.metadata });
            }
            if (!updated.affected)
                return { messageId: result.id, timestamp: result.timestamp };
            this.emitPersisted(message.sessionId, message);
        }
        catch (persistError) {
            if (result.id && (0, db_errors_1.isUniqueViolation)(persistError)) {
                await this.keepAsEchoTwin(message, result, changed, engineRef, reaped).catch(rerun);
            }
            else {
                rerun(persistError);
            }
        }
        return { messageId: result.id, timestamp: result.timestamp };
    }
    keepSentWrite(write, error) {
        const messageId = write.kind === 'insert' ? write.data.waMessageId : write.result.id;
        const context = {
            sessionId: write.sessionId,
            messageId,
            error: error instanceof Error ? error.message : String(error),
        };
        if (!this.recovery) {
            this.logger.warn(`Persisting SENT state failed after a successful send (id=${messageId})`, context);
            return;
        }
        this.logger.warn('Keeping the SENT write of a send the database refused, to write it once it answers', {
            ...context,
            action: 'sent_write_kept',
        });
        this.recovery.park(sentWriteKey(write), this.sentRerun(write, Date.now()));
    }
    sentRerun(write, since) {
        if (write.kind === 'update')
            this.rerunRows.add(write.rowId);
        return new SentRerun(write, since, this);
    }
    hasPendingSentWrite(rowId) {
        return this.rerunRows.has(rowId);
    }
    sentWriteGone(write, loss) {
        if (write.kind === 'update')
            this.rerunRows.delete(write.rowId);
        if (!loss)
            return;
        this.logger.error('A send WhatsApp accepted could not be stored as sent; its row is left as it was', undefined, {
            sessionId: write.sessionId,
            messageId: write.kind === 'insert' ? write.data.waMessageId : write.result.id,
            reason: loss,
            action: 'sent_write_lost',
        });
    }
    async rerunSentWrite(write, since) {
        if (write.kind === 'insert') {
            const data = { ...write.data, createdAt: new Date(since) };
            await this.storeOutgoing(write.sessionId, data).catch((error) => {
                if (!(error instanceof common_1.NotFoundException))
                    throw error;
            });
            return true;
        }
        const { sessionId, rowId, result, changed, engineRef } = write;
        const sent = sentPatch(changed, result, engineRef);
        try {
            let updated = await this.messageRepository.update({ id: rowId, sessionId, status: message_entity_1.MessageStatus.PENDING }, sent);
            if (!updated.affected) {
                updated = await this.messageRepository.update({ id: rowId, sessionId, status: message_entity_1.MessageStatus.FAILED }, sent);
            }
            const row = await this.messageRepository.findOne({ where: { id: rowId } });
            if (row && (updated.affected || !row.echoOf))
                this.emitPersisted(sessionId, row);
            return true;
        }
        catch (error) {
            if (!result.id || !(0, db_errors_1.isUniqueViolation)(error))
                throw error;
            const row = await this.messageRepository.findOne({ where: { id: rowId } });
            if (row) {
                const reaped = row.status !== message_entity_1.MessageStatus.PENDING;
                await this.keepAsEchoTwin(Object.assign(row, changed), result, changed, engineRef, reaped);
            }
            return true;
        }
    }
    async keepAsEchoTwin(message, result, changed, engineRef, reaped) {
        this.logger.debug(`Send echo already persisted ${result.id}; merging onto it and dropping this row`, {
            messageId: message.id,
        });
        const twin = {
            ...changed,
            status: message_entity_1.MessageStatus.SENT,
            timestamp: result.timestamp,
            echoOf: result.id,
            ...(engineRef ? { engineRef } : {}),
        };
        let marked = reaped
            ? undefined
            : await this.messageRepository.update({ id: message.id, status: message_entity_1.MessageStatus.PENDING }, twin);
        if (!marked?.affected) {
            marked = await this.messageRepository.update({ id: message.id, status: message_entity_1.MessageStatus.FAILED }, { ...twin, metadata: message.metadata });
        }
        if (!marked?.affected)
            return;
        const surviving = await this.settleEchoTwin({
            id: message.id,
            sessionId: message.sessionId,
            chatId: message.chatId,
            metadata: message.metadata,
            timestamp: result.timestamp,
            echoOf: result.id,
            engineRef,
        }, { ...message });
        if (surviving !== undefined) {
            if (surviving)
                this.emitPersisted(message.sessionId, surviving);
            return;
        }
        const retained = await this.messageRepository.findOne({ where: { id: message.id } }).catch(() => null);
        if (retained)
            this.emitPersisted(message.sessionId, retained);
    }
    async settleEchoTwin(twin, announced) {
        const { sessionId, echoOf } = twin;
        const where = { sessionId, waMessageId: echoOf };
        try {
            const echo = await this.messageRepository.findOne({ where, select: { id: true, type: true } });
            if (!echo) {
                const claimed = await this.messageRepository.update({ id: twin.id, echoOf }, { waMessageId: echoOf, echoOf: null });
                return claimed?.affected ? this.messageRepository.findOne({ where: { id: twin.id } }) : null;
            }
            const metadata = twin.metadata;
            if (echo.type !== 'revoked' && metadata && !isUrlPointerMetadata(metadata)) {
                const merged = await (0, message_metadata_1.updateMessageMetadata)(this.messageRepository, where, current => (0, message_metadata_1.mergeSentMetadata)(current, metadata));
                if (!merged)
                    return undefined;
            }
            if (twin.timestamp != null)
                await this.messageRepository.update(where, { timestamp: twin.timestamp });
            if (twin.engineRef?.addressed)
                await this.moveEchoRow(sessionId, echoOf, twin.chatId, twin.engineRef);
            const deleted = await this.messageRepository.delete({ id: twin.id, echoOf });
            if (deleted?.affected && announced) {
                void this.hookManager
                    .execute('message:deleted', { sessionId, message: announced }, { sessionId, source: 'MessageService' })
                    .catch(() => undefined);
            }
            return this.messageRepository.findOne({ where });
        }
        catch (error) {
            this.logger.warn(`Merging a sent row onto the echo-persisted row failed (id=${echoOf})`, {
                error: error instanceof Error ? error.message : String(error),
            });
            return undefined;
        }
    }
    async reconcileEchoTwins(before, limit, stopped = () => false) {
        const columns = Object.fromEntries(this.messageRepository.metadata.columns.map(column => [column.propertyName, true]));
        const twins = await this.messageRepository.find({
            where: { echoOf: (0, typeorm_2.Not)((0, typeorm_2.IsNull)()), createdAt: (0, typeorm_2.LessThan)(before) },
            select: columns,
            order: { createdAt: 'ASC' },
            take: limit,
        });
        let settled = 0;
        for (const twin of twins) {
            if (stopped())
                break;
            const { engineRef, echoOf, ...announced } = twin;
            const surviving = await this.settleEchoTwin({ ...twin, echoOf: echoOf }, announced);
            if (surviving === undefined)
                continue;
            settled++;
            if (surviving)
                this.emitPersisted(twin.sessionId, surviving);
        }
        return settled;
    }
    async moveEchoRow(sessionId, waMessageId, filed, engineRef) {
        await this.messageRepository.update({
            sessionId,
            waMessageId,
            chatId: engineRef.chatId,
            direction: message_entity_1.MessageDirection.OUTGOING,
            engineRef: (0, typeorm_2.IsNull)(),
        }, { chatId: filed, to: filed, engineRef });
    }
    getEngine(sessionId) {
        return this.engines.require(sessionId, () => new common_1.BadRequestException(`Session '${sessionId}' is not active. Start the session first.`));
    }
    async simulateTypingIfEnabled(engine, chatId, text) {
        const { simulateTyping, simulateTypingMaxMs } = (0, feature_flags_1.resolveFeatureFlags)(this.configService);
        if (!simulateTyping)
            return;
        try {
            await engine.sendChatState(chatId, 'typing');
            const maxMs = simulateTypingMaxMs;
            const planned = Math.min(maxMs, 500 + text.length * 45);
            const jittered = Math.round(planned * (0.85 + Math.random() * 0.3));
            await new Promise(resolve => setTimeout(resolve, Math.min(maxMs, jittered)));
        }
        catch (error) {
            this.logger.warn(`simulateTyping skipped: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    buildMediaInput(dto) {
        const { mimetype, data } = (0, media_cap_util_1.resolveMediaBody)(dto, {
            fallbackMimetype: 'application/octet-stream',
            requireMimetypeForBase64: true,
            checkUrl: true,
        });
        return {
            mimetype,
            data,
            filename: dto.filename,
            caption: dto.caption,
            mentions: dto.mentions,
            quotedMessageId: dto.quotedMessageId,
        };
    }
    buildCustomPreview(preview) {
        if (!preview)
            return undefined;
        const { thumbnailUrl, thumbnailBase64, ...metadata } = preview;
        const base64 = (0, media_cap_util_1.stripBase64DataUri)(thumbnailBase64);
        if (base64) {
            (0, media_cap_util_1.assertBase64WithinMediaCap)(base64, load_remote_media_1.LINK_PREVIEW_THUMBNAIL_MAX_BYTES);
            return { ...metadata, thumbnailBase64: base64 };
        }
        if (thumbnailUrl != null) {
            if (!(0, media_url_1.isMediaUrl)(thumbnailUrl)) {
                throw new common_1.BadRequestException(`customLinkPreview.thumbnailUrl: ${media_url_1.MEDIA_URL_MESSAGE}`);
            }
            return { ...metadata, thumbnailUrl };
        }
        return metadata;
    }
};
exports.MessageSendService = MessageSendService;
exports.MessageSendService = MessageSendService = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, typeorm_1.InjectRepository)(message_entity_1.Message, 'data')),
    __param(6, (0, common_1.Optional)()),
    __param(7, (0, common_1.Optional)()),
    __param(8, (0, common_1.Optional)()),
    __param(9, (0, common_1.Optional)()),
    __metadata("design:paramtypes", [typeorm_2.Repository,
        session_service_1.SessionService,
        engine_registry_service_1.EngineRegistry,
        hooks_1.HookManager,
        template_service_1.TemplateService,
        send_pacing_service_1.SendPacingService,
        config_1.ConfigService,
        chat_media_archive_service_1.ChatMediaArchiveService,
        lid_mapping_store_service_1.LidMappingStoreService,
        message_projector_service_1.MessageProjector])
], MessageSendService);
//# sourceMappingURL=message-send.service.js.map