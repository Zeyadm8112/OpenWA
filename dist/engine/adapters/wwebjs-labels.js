"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WwebjsLabels = void 0;
exports.readLocalChatLabels = readLocalChatLabels;
exports.readLabelChatIds = readLabelChatIds;
const common_1 = require("@nestjs/common");
const whatsapp_web_js_types_1 = require("../types/whatsapp-web-js.types");
const wa_id_1 = require("../identity/wa-id");
const chat_labels_unsupported_error_1 = require("../../common/errors/chat-labels-unsupported.error");
const label_not_found_error_1 = require("../../common/errors/label-not-found.error");
const engine_transport_error_1 = require("../../common/errors/engine-transport.error");
const engine_not_ready_error_1 = require("../../common/errors/engine-not-ready.error");
const wwebjs_host_1 = require("./wwebjs-host");
const wwebjs_lifecycle_1 = require("./wwebjs-lifecycle");
const wwebjs_chats_1 = require("./wwebjs-chats");
async function readLocalChatLabels(chatId) {
    const w = window;
    const chat = await w.WWebJS.getChat(chatId, { getAsModel: false });
    return chat ? (chat.labels || []).map(id => w.WWebJS.getLabel(id)) : null;
}
function readLabelChatIds(labelId) {
    const w = window;
    const items = w.require('WAWebCollections').Label.get(labelId).labelItemCollection.getModelsArray();
    return items.filter(item => item.parentType === 'Chat').map(item => item.parentId);
}
class WwebjsLabels {
    host;
    chatWrites = new Map();
    constructor(host) {
        this.host = host;
    }
    client() {
        return this.host.getClient();
    }
    async getLabels() {
        this.host.ensureReady();
        const labels = await (0, wwebjs_host_1.withPageWrite)(this.host, 'getLabels', () => this.client().getLabels());
        if (!labels) {
            return [];
        }
        return labels.map(label => ({
            id: String(label.id),
            name: String(label.name),
            hexColor: String(label.hexColor),
        }));
    }
    async getChatsByLabel(labelId) {
        this.host.ensureReady();
        let chats;
        const since = (0, wwebjs_host_1.navigationsSeen)(this.host);
        try {
            chats = await this.client()
                .getChatsByLabelId(labelId)
                .catch((error) => this.readLabelChatsLocally(labelId, error));
        }
        catch (error) {
            if (error instanceof engine_not_ready_error_1.EngineNotReadyError)
                throw error;
            (0, wwebjs_host_1.rethrowIfNavigation)(this.host, error, since);
            if (this.host.isPageTransportError(error)) {
                this.host.reportIfPageTransportError(error, 'getChatsByLabel');
                throw new engine_transport_error_1.EngineTransportError(`Transport died while listing chats for label ${labelId}`);
            }
            if ((0, wwebjs_lifecycle_1.isProtocolTimeout)(error)) {
                throw new engine_transport_error_1.EngineTransportError(`WhatsApp Web did not answer the chat list for label ${labelId} in time`);
            }
            this.host.logger.debug('getChatsByLabelId rejected; treating the label as not found', {
                labelId,
                error: error instanceof Error ? error.message : String(error),
            });
            throw new label_not_found_error_1.LabelNotFoundError(labelId);
        }
        const summaries = [];
        for (const chat of chats ?? []) {
            const id = chat?.id?._serialized;
            if (!chat || !id)
                continue;
            summaries.push((0, wwebjs_chats_1.summarizeChat)(chat, id));
        }
        return summaries;
    }
    async readLabelChatsLocally(labelId, error) {
        if (!(0, wwebjs_chats_1.isPageInvariant)(error))
            throw error;
        const page = this.client().pupPage;
        return (0, wwebjs_chats_1.readChats)(this.host, 'getChatsByLabel', await page.evaluate(readLabelChatIds, labelId));
    }
    async getLabelById(labelId) {
        this.host.ensureReady();
        const labels = await (0, wwebjs_host_1.withPageWrite)(this.host, 'getLabelById', () => this.client().getLabels());
        const label = labels?.find(candidate => String(candidate.id) === labelId);
        if (!label) {
            return null;
        }
        return {
            id: String(label.id),
            name: String(label.name),
            hexColor: String(label.hexColor),
        };
    }
    async getChatLabels(chatId) {
        this.host.ensureReady();
        if ((0, wa_id_1.isChannelJid)(chatId)) {
            return [];
        }
        return (await this.readChatLabels(chatId))?.labels ?? [];
    }
    async readChatLabels(chatId) {
        let id = chatId;
        const labels = await (0, wwebjs_host_1.withPageWrite)(this.host, 'getChatLabels', async () => {
            const chat = await this.client()
                .getChatById(chatId)
                .catch(error => (0, wwebjs_chats_1.recoverGroupChatById)(this.host, 'getChatLabels', chatId, error));
            if (!chat)
                return null;
            id = (0, whatsapp_web_js_types_1.readWid)(chat.id) ?? chatId;
            return chat
                .getLabels()
                .then(res => res ?? [])
                .catch(async (error) => {
                if (!(0, wwebjs_chats_1.isPageInvariant)(error))
                    throw error;
                const page = this.client().pupPage;
                return page.evaluate(readLocalChatLabels, chatId);
            });
        });
        if (!labels) {
            return null;
        }
        return {
            id,
            labels: labels.map(label => ({
                id: String(label.id),
                name: String(label.name),
                hexColor: String(label.hexColor),
            })),
        };
    }
    async addLabelToChat(chatId, labelId) {
        this.host.ensureReady();
        await this.changeChatLabel(chatId, labelId, true);
    }
    async removeLabelFromChat(chatId, labelId) {
        this.host.ensureReady();
        await this.changeChatLabel(chatId, labelId, false);
    }
    async changeChatLabel(chatId, labelId, add) {
        if ((0, wa_id_1.isChannelJid)(chatId)) {
            throw new chat_labels_unsupported_error_1.ChatLabelsUnsupportedError('Channels do not support chat labels.');
        }
        const queue = await this.resolveChatId(chatId);
        const previous = this.chatWrites.get(queue) ?? Promise.resolve();
        const write = previous.then(() => this.writeChatLabel(chatId, labelId, add));
        const tail = write.then(() => undefined, () => undefined);
        this.chatWrites.set(queue, tail);
        void tail.then(() => {
            if (this.chatWrites.get(queue) === tail)
                this.chatWrites.delete(queue);
        });
        await write;
    }
    async resolveChatId(chatId) {
        const chat = await (0, wwebjs_host_1.withPageWrite)(this.host, 'changeChatLabel', () => this.client()
            .getChatById(chatId)
            .catch(error => (0, wwebjs_chats_1.recoverGroupChatById)(this.host, 'changeChatLabel', chatId, error)));
        return (0, whatsapp_web_js_types_1.readWid)(chat?.id) ?? chatId;
    }
    async writeChatLabel(chatId, labelId, add) {
        const current = await this.readChatLabels(chatId);
        if (!current) {
            throw new common_1.NotFoundException(`Chat ${chatId} does not exist on this session`);
        }
        const ids = new Set(current.labels.map(label => label.id));
        if (add) {
            ids.add(labelId);
        }
        else {
            ids.delete(labelId);
        }
        try {
            await (0, wwebjs_host_1.withPageWrite)(this.host, 'changeChatLabel', () => this.client().addOrRemoveLabels([...ids], [current.id]));
        }
        catch (error) {
            if (String(error instanceof Error ? error.message : error).includes('LT01')) {
                throw new chat_labels_unsupported_error_1.ChatLabelsUnsupportedError();
            }
            throw error;
        }
        if (add) {
            const labels = await (0, wwebjs_host_1.withPageWrite)(this.host, 'changeChatLabel', () => this.getLabels());
            if (!labels.some(label => label.id === labelId))
                throw new label_not_found_error_1.LabelNotFoundError(labelId);
        }
        this.host.logger.debug(add ? 'Added label to chat' : 'Removed label from chat', { labelId, chatId });
    }
}
exports.WwebjsLabels = WwebjsLabels;
//# sourceMappingURL=wwebjs-labels.js.map