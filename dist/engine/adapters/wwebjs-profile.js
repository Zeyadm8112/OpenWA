"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WwebjsProfile = void 0;
exports.readStatusSetterInPage = readStatusSetterInPage;
const engine_not_ready_error_1 = require("../../common/errors/engine-not-ready.error");
const engine_page_reloading_error_1 = require("../../common/errors/engine-page-reloading.error");
const engine_refused_error_1 = require("../../common/errors/engine-refused.error");
const engine_not_supported_error_1 = require("../../common/errors/engine-not-supported.error");
const wwebjs_messaging_1 = require("./wwebjs-messaging");
const wwebjs_groups_1 = require("./wwebjs-groups");
const wwebjs_page_writes_1 = require("./wwebjs-page-writes");
const wwebjs_host_1 = require("./wwebjs-host");
function readStatusSetterInPage() {
    let bridge;
    try {
        bridge = window.require('WAWebContactStatusBridge');
    }
    catch (err) {
        if (typeof window.require !== 'function')
            throw err;
    }
    return typeof bridge?.setMyStatus === 'function';
}
class WwebjsProfile {
    host;
    constructor(host) {
        this.host = host;
    }
    client() {
        return this.host.getClient();
    }
    async createCallLink(type, startTime) {
        this.host.ensureReady();
        const link = await (0, wwebjs_host_1.reportPageDeath)(this.host, 'createCallLink', () => this.client().createCallLink(new Date(startTime), type === 'video' ? 'video' : 'voice'));
        if (!link) {
            throw new engine_refused_error_1.EngineRefusedError('WhatsApp did not return a call link');
        }
        return link;
    }
    ownAccountId() {
        const id = this.client().info?.wid?._serialized;
        if (!id)
            throw new engine_not_ready_error_1.EngineNotReadyError('The WhatsApp client has not reported its own account id yet. Retry shortly.');
        return id;
    }
    async deleteProfilePicture() {
        this.host.ensureReady();
        const chatId = this.ownAccountId();
        const since = (0, wwebjs_host_1.navigationsSeen)(this.host);
        const status = await (0, wwebjs_host_1.withPageWrite)(this.host, 'deleteProfilePicture', () => this.client().pupPage.evaluate(wwebjs_groups_1.deleteGroupPictureInPage, chatId));
        if (status === 'missing') {
            (0, wwebjs_host_1.throwIfNavigatedSince)(this.host, since);
            throw new engine_not_supported_error_1.EngineNotSupportedError('deleteProfilePicture(no picture delete job on this build)');
        }
        (0, wwebjs_page_writes_1.settleWriteStatus)(status, {
            request: 'the profile picture removal',
            nothing: 'removed nothing',
            refused: refusedWith => `the engine rejected the profile picture removal (WhatsApp answered ${refusedWith})`,
        });
        this.host.logger.log('Deleted profile picture');
    }
    async setProfileName(name) {
        this.host.ensureReady();
        const ok = await (0, wwebjs_host_1.withPageWrite)(this.host, 'setProfileName', () => this.client().setDisplayName(name));
        if (!ok) {
            throw new engine_refused_error_1.EngineRefusedError('the engine rejected the profile name change');
        }
        this.host.logger.log('Updated profile name');
    }
    async setProfileStatus(status) {
        this.host.ensureReady();
        const client = this.client();
        const page = client.pupPage;
        await (0, wwebjs_host_1.withPageWrite)(this.host, 'setProfileStatus', async () => {
            const since = (0, wwebjs_host_1.navigationsSeen)(this.host);
            if (!(await page.evaluate(readStatusSetterInPage))) {
                (0, wwebjs_host_1.throwIfNavigatedSince)(this.host, since);
                throw new engine_not_supported_error_1.EngineNotSupportedError('setProfileStatus(no status setter on this build)');
            }
            await client.setStatus(status);
        });
        this.host.logger.log('Updated profile status');
    }
    async setProfilePicture(media) {
        this.host.ensureReady();
        const messageMedia = await (0, wwebjs_messaging_1.toMessageMedia)(media, this.host.config.proxy?.url);
        const client = this.client();
        const chatId = this.ownAccountId();
        const answer = await (0, wwebjs_host_1.withPageWrite)(this.host, 'setProfilePicture', () => client.pupPage.evaluate(wwebjs_page_writes_1.runWriteInPage, {
            kind: 'picture',
            chatId,
            picture: messageMedia,
        }));
        if (answer === 'no-helpers')
            throw new engine_page_reloading_error_1.EnginePageReloadingError();
        if (answer === 'missing')
            throw new engine_not_supported_error_1.EngineNotSupportedError('setProfilePicture(no write job on this build)');
        const refusal = 'the engine rejected the profile picture change';
        (0, wwebjs_page_writes_1.settleWriteStatus)(answer.status, {
            request: 'the profile picture change',
            nothing: 'changed nothing',
            refused: (status, local) => local
                ? `${refusal} (the page says this account may not change it, nothing was sent)`
                : `${refusal} (WhatsApp answered ${status})`,
        }, answer.local);
        this.host.logger.log('Updated profile picture');
    }
}
exports.WwebjsProfile = WwebjsProfile;
//# sourceMappingURL=wwebjs-profile.js.map