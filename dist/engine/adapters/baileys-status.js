"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BaileysStatus = void 0;
const common_1 = require("@nestjs/common");
const baileys_messaging_1 = require("./baileys-messaging");
const baileys_audio_probe_1 = require("./baileys-audio-probe");
const engine_refused_error_1 = require("../../common/errors/engine-refused.error");
const engine_not_ready_error_1 = require("../../common/errors/engine-not-ready.error");
const engine_not_sent_error_1 = require("../../common/errors/engine-not-sent.error");
const baileys_query_deadline_1 = require("./baileys-query-deadline");
const STATUS_TTL_MS = 24 * 3_600_000;
class BaileysStatus {
    host;
    audiences = new Map();
    constructor(host) {
        this.host = host;
    }
    sock(expected) {
        this.host.ensureReady();
        const socket = this.host.getSocket();
        if (expected && socket !== expected)
            throw new engine_not_ready_error_1.EngineNotReadyError();
        return socket;
    }
    async sendStatus(content, options, expected, lost = baileys_messaging_1.CONNECTION_LOST_DURING_STATUS_POST) {
        const sock = this.sock(expected);
        const deadline = this.host.sessionProxyUrl() ? { mediaUploadTimeoutMs: baileys_query_deadline_1.BAILEYS_QUERY_BUDGET_MS } : {};
        const sendOptions = { ...options, ...deadline, upload: (0, baileys_messaging_1.uploadBeforeRelay)(sock) };
        try {
            return await sock.sendMessage('status@broadcast', content, sendOptions);
        }
        catch (error) {
            if (this.host.getSocketOrNull() !== sock)
                throw (0, engine_not_sent_error_1.provesNothingSent)(error)
                    ? (0, engine_not_sent_error_1.markNothingSent)(new engine_not_ready_error_1.EngineNotReadyError())
                    : (0, engine_not_sent_error_1.markOutcomeUnknown)(new engine_not_ready_error_1.EngineNotReadyError(lost));
            throw (0, baileys_messaging_1.mapSendRefusal)(error);
        }
    }
    postTextStatus(text, options) {
        return this.postStatus({ text, linkPreview: null }, options);
    }
    postImageStatus(media, options) {
        return this.postMediaStatus('image', media, options);
    }
    postVideoStatus(media, options) {
        return this.postMediaStatus('video', media, options);
    }
    postVoiceStatus(media, options) {
        return this.postMediaStatus('voice', media, options);
    }
    async postMediaStatus(kind, media, options) {
        const socket = this.sock();
        this.requireRecipients(options);
        const fallbackType = kind === 'image' ? 'image/jpeg' : kind === 'video' ? 'video/mp4' : 'audio/ogg; codecs=opus';
        const { data, mimetype } = await (0, baileys_messaging_1.resolveMediaBuffer)(media, this.host.sessionProxyUrl(), fallbackType);
        const content = kind === 'image'
            ? { image: data, caption: options.caption, mimetype }
            : kind === 'video'
                ? { video: data, caption: options.caption, mimetype, ...(await (0, baileys_audio_probe_1.describeVideo)(data)) }
                : { audio: data, mimetype, ptt: true, ...(await (0, baileys_audio_probe_1.describeAudio)(data, true)) };
        return this.postStatus(content, options, socket);
    }
    requireRecipients(options) {
        if (!options.recipients?.length) {
            throw new common_1.BadRequestException('recipients is required to post a status on the Baileys engine');
        }
        return options.recipients;
    }
    async deleteStatus(statusId) {
        this.host.ensureReady();
        const audience = this.audiences.get(statusId);
        if (!audience || audience.expiresAt <= Date.now()) {
            throw new engine_refused_error_1.EngineRefusedError(`status ${statusId} was not posted by this session in the last 24 hours, so its recipients are ` +
                'unknown and the revoke cannot be addressed to them');
        }
        const sent = await this.sendStatus({
            delete: {
                remoteJid: 'status@broadcast',
                fromMe: true,
                id: statusId,
                participant: this.host.toEngineJid(this.host.normalizedSelfJid()),
            },
        }, { statusJidList: audience.jids }, undefined, baileys_messaging_1.CONNECTION_LOST_DURING_STATUS_REVOKE);
        this.host.rememberOwnSend(sent?.key?.id);
    }
    async postStatus(content, options, expected) {
        this.host.ensureReady();
        const statusJidList = this.requireRecipients(options).map(r => this.host.toEngineJid(r));
        const sent = await this.sendStatus(content, {
            statusJidList,
            backgroundColor: options.backgroundColor,
            font: options.font,
        }, expected);
        this.host.rememberOwnSend(sent?.key?.id);
        const now = Date.now();
        for (const [id, audience] of this.audiences) {
            if (audience.expiresAt > now)
                break;
            this.audiences.delete(id);
        }
        if (sent?.key?.id)
            this.audiences.set(sent.key.id, { jids: statusJidList, expiresAt: now + STATUS_TTL_MS });
        return this.toStatusResult(sent);
    }
    toStatusResult(sent) {
        const ts = sent?.messageTimestamp ? new Date(this.host.toUnixSeconds(sent.messageTimestamp) * 1000) : new Date();
        return {
            statusId: sent?.key?.id ?? '',
            timestamp: ts,
            expiresAt: new Date(ts.getTime() + STATUS_TTL_MS),
        };
    }
}
exports.BaileysStatus = BaileysStatus;
//# sourceMappingURL=baileys-status.js.map