"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WwebjsChannels = void 0;
exports.runChannelWriteInPage = runChannelWriteInPage;
const whatsapp_web_js_1 = require("whatsapp-web.js");
const whatsapp_web_js_types_1 = require("../types/whatsapp-web-js.types");
const engine_not_supported_error_1 = require("../../common/errors/engine-not-supported.error");
const engine_page_reloading_error_1 = require("../../common/errors/engine-page-reloading.error");
const engine_refused_error_1 = require("../../common/errors/engine-refused.error");
const engine_transport_error_1 = require("../../common/errors/engine-transport.error");
const channel_not_found_error_1 = require("../../common/errors/channel-not-found.error");
const wwebjs_host_1 = require("./wwebjs-host");
const wwebjs_page_writes_1 = require("./wwebjs-page-writes");
async function runChannelWriteInPage(write, channelId) {
    const w = window;
    try {
        if (write === 'mute' || write === 'unmute') {
            const utils = w.require('WAWebNewsletterModelUtils');
            await w.require('WAWebNewsletterUpdateUserSettingJob').updateNewsletterUserSetting({
                newsletterJid: w.require('WAJids').toNewsletterJid(channelId),
                type: utils.ADMIN_NOTIFICATIONS,
                muteExpirationValue: write === 'mute' ? utils.MUTED_STATE : utils.UNMUTED_STATE,
            });
            return { status: 200 };
        }
        const deleter = write === 'delete' ? w.require('WAWebNewsletterDeleteAction') : undefined;
        const leaver = write === 'unsubscribe' ? w.require('WAWebNewsletterUnsubscribeAction') : undefined;
        const helpers = w.WWebJS;
        if (typeof helpers?.getChat !== 'function')
            return 'no-helpers';
        const channel = await helpers.getChat(channelId, { getAsModel: false });
        if (!channel)
            return { status: 403 };
        if (write === 'delete') {
            await deleter.deleteNewsletterAction(channel);
        }
        else {
            if (channel.newsletterMetadata?.membershipType === 'owner')
                return { status: 403 };
            await leaver.unsubscribeFromNewsletterAction(channel, { eventSurface: 3, deleteLocalModels: true });
        }
        return { status: 200 };
    }
    catch (err) {
        const failure = err;
        if (typeof failure?.name === 'string' && failure.name.endsWith('ServerStatusCodeError')) {
            const text = String(failure.message);
            if (failure.status === 423 && text === 'newsletter-suspended')
                return { status: 403 };
            if (failure.status === 500 &&
                [
                    'xwa2_newsletter_delete_v2 is null',
                    'unexpected-null-mex-response',
                    'unexpected_mex_mutation_response',
                ].includes(text)) {
                return { status: 403 };
            }
            return { status: typeof failure.status === 'number' ? failure.status : 403 };
        }
        throw err;
    }
}
class WwebjsChannels {
    host;
    constructor(host) {
        this.host = host;
    }
    client() {
        return this.host.getClient();
    }
    withPage(context, op) {
        return (0, wwebjs_host_1.withPageWrite)(this.host, context, op);
    }
    async getSubscribedChannels() {
        this.host.ensureReady();
        const channels = await this.withPage('getSubscribedChannels', () => this.client().getChannels());
        if (!channels) {
            return [];
        }
        return channels.map((ch) => ({
            id: (0, whatsapp_web_js_types_1.readWid)(ch.id) || '',
            name: String(ch.name || ''),
            description: ch.description ? String(ch.description) : undefined,
            inviteCode: ch.inviteCode ? String(ch.inviteCode) : undefined,
            subscriberCount: ch.subscriberCount ? Number(ch.subscriberCount) : undefined,
            verified: ch.verified ? Boolean(ch.verified) : undefined,
        }));
    }
    async createChannel(name, description) {
        this.host.ensureReady();
        const result = await (0, wwebjs_host_1.reportPageDeath)(this.host, 'createChannel', () => this.client().createChannel(name, description === undefined ? {} : { description }));
        if (typeof result === 'string' || !result?.nid) {
            throw new engine_refused_error_1.EngineRefusedError(typeof result === 'string' ? result : `Failed to create the channel '${name}'`);
        }
        const channelId = (0, whatsapp_web_js_types_1.readWid)(result.nid);
        if (!channelId) {
            throw new engine_refused_error_1.EngineRefusedError(`Channel '${name}' was created but its id was unreadable — refusing to return it`);
        }
        return {
            id: String(channelId),
            name: String(result.title ?? name),
            ...(description === undefined ? {} : { description }),
            ...(result.inviteLink ? { inviteCode: result.inviteLink.split('/').pop() } : {}),
        };
    }
    async demoteChannelAdmin(_channelId, _userId) {
        this.host.ensureReady();
        throw new engine_not_supported_error_1.EngineNotSupportedError('demoteChannelAdmin');
    }
    async transferChannelOwnership(_channelId, _newOwnerId) {
        this.host.ensureReady();
        throw new engine_not_supported_error_1.EngineNotSupportedError('transferChannelOwnership');
    }
    async writeToChannel(op, write, channelId, request, refusal) {
        const answer = await (0, wwebjs_host_1.withPageWrite)(this.host, op, () => this.client().pupPage.evaluate(runChannelWriteInPage, write, channelId));
        if (answer === 'no-helpers')
            throw new engine_page_reloading_error_1.EnginePageReloadingError();
        const { status } = answer;
        if (status >= 200 && status < 300)
            return;
        if ((0, wwebjs_page_writes_1.isRetryableStatus)(status)) {
            throw new engine_transport_error_1.EngineTransportError(`WhatsApp Web reported ${status} for ${request}, and it may or may not have been applied. ` +
                'Check before repeating it.');
        }
        throw new engine_refused_error_1.EngineRefusedError(refusal);
    }
    async deleteChannel(channelId) {
        this.host.ensureReady();
        await this.writeToChannel('deleteChannel', 'delete', channelId, `the delete of channel ${channelId}`, `Failed to delete channel ${channelId}`);
    }
    async muteChannel(channelId, mute) {
        this.host.ensureReady();
        if (!channelId.endsWith('@newsletter')) {
            throw new channel_not_found_error_1.ChannelNotFoundError(channelId);
        }
        const chat = (await (0, wwebjs_host_1.withPageWrite)(this.host, 'muteChannel', () => this.client().getChatById(channelId)));
        const act = mute ? chat?.mute : chat?.unmute;
        if (!act) {
            throw new channel_not_found_error_1.ChannelNotFoundError(channelId);
        }
        this.host.ensureReady();
        const verb = mute ? 'mute' : 'unmute';
        await this.writeToChannel('muteChannel', verb, channelId, `the ${verb} of channel ${channelId}`, `Failed to ${verb} channel ${channelId}`);
    }
    async getChannelById(channelId) {
        this.host.ensureReady();
        const channels = await this.getSubscribedChannels();
        return channels.find(c => c.id === channelId) ?? null;
    }
    async subscribeToChannel(_inviteCode) {
        this.host.ensureReady();
        throw new engine_not_supported_error_1.EngineNotSupportedError('subscribeToChannel');
    }
    async unsubscribeFromChannel(channelId) {
        this.host.ensureReady();
        await this.writeToChannel('unsubscribeFromChannel', 'unsubscribe', channelId, `the unsubscription from channel ${channelId}`, `Failed to unsubscribe from channel ${channelId}`);
        this.host.logger.debug('Unsubscribed from channel', { channelId });
    }
    async getChannelMessages(channelId, limit = 50) {
        this.host.ensureReady();
        const channels = await this.withPage('getChannelMessages', () => this.client().getChannels());
        const channel = channels?.find(c => (0, whatsapp_web_js_types_1.readWid)(c.id) === channelId);
        if (!channel) {
            throw new channel_not_found_error_1.ChannelNotFoundError(channelId);
        }
        const safeLimit = Number.isFinite(limit) && limit >= 1 ? Math.trunc(limit) : 50;
        const messages = await this.withPage('getChannelMessages', () => channel.fetchMessages({ limit: safeLimit }));
        const posts = (messages ?? []).filter(msg => msg.type !== whatsapp_web_js_1.MessageTypes.REVOKED && (Boolean(msg.body) || Boolean(msg.hasMedia)));
        return posts.map(msg => ({
            id: (0, whatsapp_web_js_types_1.readWid)(msg.id) || '',
            body: String(msg.body || ''),
            timestamp: Number(msg.timestamp),
            hasMedia: Boolean(msg.hasMedia),
        }));
    }
}
exports.WwebjsChannels = WwebjsChannels;
//# sourceMappingURL=wwebjs-channels.js.map