"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BaileysAdapter = exports.createProxyAgent = void 0;
const chat_labels_unsupported_error_1 = require("../../common/errors/chat-labels-unsupported.error");
const engine_not_ready_error_1 = require("../../common/errors/engine-not-ready.error");
const wa_id_1 = require("../identity/wa-id");
const baileys_channels_1 = require("./baileys-channels");
const baileys_catalog_1 = require("./baileys-catalog");
const baileys_contacts_1 = require("./baileys-contacts");
const baileys_events_1 = require("./baileys-events");
const recovery_queue_1 = require("../../common/utils/recovery-queue");
const baileys_groups_1 = require("./baileys-groups");
const baileys_history_1 = require("./baileys-history");
const baileys_own_sends_1 = require("./baileys-own-sends");
const baileys_lifecycle_1 = require("./baileys-lifecycle");
const baileys_messaging_1 = require("./baileys-messaging");
const baileys_status_1 = require("./baileys-status");
const whatsapp_engine_interface_1 = require("../interfaces/whatsapp-engine.interface");
const engine_not_supported_error_1 = require("../../common/errors/engine-not-supported.error");
const engine_refused_error_1 = require("../../common/errors/engine-refused.error");
const engine_not_sent_error_1 = require("../../common/errors/engine-not-sent.error");
const engine_transport_error_1 = require("../../common/errors/engine-transport.error");
const common_1 = require("@nestjs/common");
const logger_service_1 = require("../../common/services/logger.service");
const auth_dir_paths_1 = require("../auth-dir-paths");
const baileys_session_store_1 = require("./baileys-session-store");
const inbound_media_cap_1 = require("./inbound-media-cap");
const concurrency_limiter_1 = require("../../common/utils/concurrency-limiter");
const baileys_query_deadline_1 = require("./baileys-query-deadline");
var baileys_lifecycle_2 = require("./baileys-lifecycle");
Object.defineProperty(exports, "createProxyAgent", { enumerable: true, get: function () { return baileys_lifecycle_2.createProxyAgent; } });
class BaileysAdapter {
    config;
    contactPhoneLookupPersistence = 'seed';
    logger = (0, logger_service_1.createLogger)('BaileysAdapter');
    inboundLimiter = new concurrency_limiter_1.ConcurrencyLimiter((0, inbound_media_cap_1.inboundMediaConcurrency)());
    authPath;
    sessionStore;
    groups;
    messaging;
    contacts;
    statusOps;
    channels;
    catalog;
    history;
    events;
    lifecycle;
    callbacks = {};
    accountClears = 0;
    get sock() {
        return this.lifecycle.sock;
    }
    set sock(value) {
        this.lifecycle.sock = value;
    }
    get liveCalls() {
        return this.events.liveCalls;
    }
    loadLib() {
        return this.lifecycle.loadLib();
    }
    ownSends = new baileys_own_sends_1.OwnSendRegistry();
    constructor(config) {
        this.config = config;
        this.authPath = (0, auth_dir_paths_1.baileysAuthDir)(config.authDir, config.sessionId);
        this.sessionStore = new baileys_session_store_1.BaileysSessionStore(config.lidMappingStore, config.sessionId, config.chatStateStore);
        const delegates = {};
        const membersOf = (metadata) => metadata.participants.map(participant => ({
            ids: [participant.id, participant.lid, participant.phoneNumber].filter((jid) => !!jid),
            admin: !!participant.admin,
        }));
        const readGroupMembers = async (groupId) => {
            const sock = this.sock;
            if (!sock)
                return null;
            const query = () => (0, baileys_query_deadline_1.withQueryDeadline)(sock.groupMetadata(groupId), baileys_query_deadline_1.BAILEYS_QUERY_BUDGET_MS, 'WhatsApp did not answer the group metadata query in time');
            return membersOf((await this.lifecycle.groupMetadata.read(groupId, query)) ?? (await query()));
        };
        const host = {
            getSocket: () => {
                if (!this.sock)
                    throw new engine_not_ready_error_1.EngineNotReadyError();
                return this.sock;
            },
            getSocketOrNull: () => this.sock,
            logger: this.logger,
            toNeutralJid: jid => {
                const ownLid = this.sock?.user?.lid;
                if (ownLid && (0, wa_id_1.parseWaId)(jid).kind === 'lid' && (0, wa_id_1.parseWaId)(jid).userPart === (0, wa_id_1.parseWaId)(ownLid).userPart) {
                    return (0, wa_id_1.toNeutralJid)(this.normalizedSelfJid());
                }
                return this.sessionStore.toNeutralJid(jid);
            },
            normalizedSelfJid: () => this.normalizedSelfJid(),
            loadLib: () => this.loadLib(),
            getFetchDispatcher: () => this.lifecycle.fetchDispatcher(),
            sessionProxyUrl: () => this.config.proxyUrl,
            toUnixSeconds: baileys_history_1.toUnixSeconds,
            inboundLimiter: this.inboundLimiter,
            recordKeyLidMappings: key => this.sessionStore.recordKeyLidMappings(key),
            recordMessage: (msg, type, order, withhold) => this.sessionStore.recordMessage(msg, type, order, withhold),
            nextMessageOrder: () => this.sessionStore.nextMessageOrder(),
            recordMessageEdit: (chatId, messageId, text, type, accept) => this.sessionStore.recordMessageEdit(chatId, messageId, text, type, accept),
            putStoredMessage: msg => {
                const clears = this.accountClears;
                return this.config.messageStore?.put(this.config.dbSessionId, msg).catch((error) => {
                    const lib = this.lifecycle.loadedLib;
                    const callback = this.callbacks.onStoredCopyRefused;
                    const current = clears === this.accountClears;
                    if (lib && callback && msg.key.id && current && (0, recovery_queue_1.isDatabaseUnavailable)(error)) {
                        callback({ messageId: msg.key.id, raw: (0, baileys_events_1.keptInboundRaw)(lib, msg) });
                    }
                    throw error;
                });
            },
            updateStoredMessage: (messageId, change) => this.config.messageStore?.update(this.config.dbSessionId, messageId, change),
            removeStoredMessage: (messageId, shouldRemove) => this.config.messageStore?.remove(this.config.dbSessionId, messageId, shouldRemove),
            wasDeletedForEveryone: messageId => this.events.wasDeletedForEveryone(messageId),
            markDeletedForEveryone: messageId => this.events.markDeletedForEveryone(messageId),
            applyHistoryRevoke: (target, envelope) => this.events.applyHistoryRevoke(target, envelope),
            pendingEditOf: (messageId, target) => this.events.pendingEditOf(messageId, target),
            rememberOwnSend: id => this.ownSends.remember(id),
            consumeOwnSend: id => this.ownSends.consume(id),
            getAdmitInbound: () => this.callbacks.admitInbound,
            getLoadedLib: () => this.lifecycle.loadedLib,
            getOnMessage: () => this.callbacks.onMessage,
            getOnMessageCreate: () => this.callbacks.onMessageCreate,
            getOnMessageRevoked: () => this.callbacks.onMessageRevoked,
            getOnMessageEdited: () => this.callbacks.onMessageEdited,
            getOnMessageReaction: () => this.callbacks.onMessageReaction,
            getOnMessageAck: () => this.callbacks.onMessageAck,
            getOnMessageReceipt: () => this.callbacks.onMessageReceipt,
            readGroupRoster: async (groupId) => (await readGroupMembers(groupId))?.map(member => member.ids) ?? null,
            readGroupMembers,
            peekGroupMembers: groupId => {
                const cached = this.lifecycle.groupMetadata.peek(groupId);
                return cached ? membersOf(cached) : null;
            },
            getOnGroupEvent: () => this.callbacks.onGroupEvent,
            getOnEventResponse: () => this.callbacks.onEventResponse,
            getOnPollVote: () => this.callbacks.onPollVote,
            getOnCall: () => this.callbacks.onCall,
            getOnPresenceUpdate: () => this.callbacks.onPresenceUpdate,
            getOnCallOutcome: () => this.callbacks.onCallOutcome,
            ensureReady: () => this.ensureReady(),
            toEngineJid: jid => this.sessionStore.toEngineJid(jid),
            chatJid: chatId => this.sessionStore.chatJid(chatId),
            forgetGroupMetadata: groupId => this.lifecycle.groupMetadata.invalidate(groupId),
            getEphemeralExpiration: chatId => this.sessionStore.getEphemeralExpiration(chatId),
            getStoredMessage: messageId => this.config.messageStore?.getMessage(this.config.dbSessionId, messageId),
            keepUnreadInbound: (msg, targetId) => {
                const lib = this.lifecycle.loadedLib;
                const callback = this.callbacks.onInboundUnreadable;
                if (!lib || !callback || !msg.key.id)
                    return;
                callback({ messageId: msg.key.id, raw: (0, baileys_events_1.keptInboundRaw)(lib, msg), ...(targetId ? { targetId } : {}) });
            },
            isChangeKept: targetId => this.callbacks.isChangeKept?.(targetId) === true,
            isStoredCopyKept: messageId => this.callbacks.isStoredCopyKept?.(messageId) === true,
            accountClears: () => this.accountClears,
            isReady: () => this.getStatus() === whatsapp_engine_interface_1.EngineStatus.READY,
            onStoredAccountCleared: () => {
                this.accountClears++;
                this.callbacks.onStoredAccountCleared?.();
            },
            onStoredAccountWipeRefused: before => this.callbacks.onStoredAccountWipeRefused?.({ raw: JSON.stringify({ before: before.toISOString() }) }),
            keepStoredChange: (messageId, changeId, change) => this.callbacks.onStoredChangeRefused?.({
                messageId,
                changeId,
                raw: JSON.stringify({ messageId, change }),
                kind: change.kind,
            }),
            noteUnreadStoredMessage: key => delegates.events?.noteUnreadStoredMessage(key),
            getStoredMessages: messageIds => this.config.messageStore?.getMessages(this.config.dbSessionId, messageIds),
            recordLidMapping: (lid, pn, isReported = true) => this.sessionStore.addLidMappings([{ lid: `${lid.split('@')[0].split(':')[0]}@lid`, pn }], isReported),
            mapMessage: (msg, contentType, opts) => this.events.mapMessage(msg, contentType, opts),
            listContacts: () => this.sessionStore.listContacts(),
            contactCount: () => this.sessionStore.listContacts().length,
            findContact: contactId => this.sessionStore.findContact(contactId),
            resolvePhone: contactId => this.sessionStore.resolvePhone(contactId),
            findPersistedLidPhone: lid => this.config.lidMappingStore?.findPhoneForLid?.(lid) ?? Promise.resolve(null),
            listChats: () => this.sessionStore.listChats(),
            lastMessage: chatId => this.sessionStore.lastMessage(chatId),
            lastInboundMessage: chatId => this.sessionStore.lastInboundMessage(chatId),
            hasUnrecordedInbound: chatId => this.sessionStore.followsLastInbound(chatId, this.events.receivedInFlight()),
            isMarkedUnread: chatId => this.sessionStore.isMarkedUnread(chatId),
            clearUnread: (chatId, marks) => this.sessionStore.clearUnread(chatId, marks),
            keepUnread: chatId => this.sessionStore.keepUnread(chatId),
            expectReadEcho: jid => this.sessionStore.expectReadEcho(jid),
            endReadEcho: jid => this.sessionStore.endReadEcho(jid),
            dropReadEchoes: () => this.sessionStore.dropReadEchoes(),
            clearNumberIdCache: () => this.messaging.clearNumberIdCache(),
            lidOf: jid => this.sessionStore.lidOf(jid),
            chatTwins: jid => this.sessionStore.chatTwins(jid),
            chatDeletedAt: chatId => this.sessionStore.chatDeletedAt(chatId),
            upsertContacts: records => this.sessionStore.upsertContacts(records),
            upsertChats: records => this.sessionStore.upsertChats(records),
            removeChats: ids => this.sessionStore.removeChats(ids),
            seedStoredPreviews: rows => this.sessionStore.seedStoredPreviews(rows),
            extractEphemeralDuration: msg => this.sessionStore.extractEphemeralDuration(msg),
            getOnHistoryMessages: () => this.callbacks.onHistoryMessages,
            getStoredWriteGeneration: () => this.events.getStoredWriteGeneration(),
            authPath: this.authPath,
            config: this.config,
            get liveCalls() {
                return delegates.events.liveCalls;
            },
            extractPhone: id => this.extractPhone(id),
            addLidMappings: mappings => this.sessionStore.addLidMappings(mappings),
            handleMessagesUpsert: event => this.events.handleMessagesUpsert(event),
            handleMessagesUpdate: updates => this.events.handleMessagesUpdate(updates),
            handleMessageReceiptUpdate: updates => this.events.handleMessageReceiptUpdate(updates),
            logContactEvent: (event, records) => this.events.logContactEvent(event, records),
            handleGroupParticipantsUpdate: event => this.events.handleGroupParticipantsUpdate(event),
            handleGroupsUpdate: updates => this.events.handleGroupsUpdate(updates),
            handleGroupsUpsert: groups => this.events.handleGroupsUpsert(groups),
            handleGroupJoinRequest: event => this.events.handleGroupJoinRequest(event),
            handleCallEvents: calls => this.events.handleCallEvents(calls),
            handlePresenceUpdate: update => this.events.handlePresenceUpdate(update),
            fenceStoredWrites: () => this.events.fenceStoredWrites(),
            captureHistoryMessages: messages => this.history.captureHistoryMessages(messages),
            hydrateNames: () => this.history.hydrateNames(),
            restoreAddressbookSnapshot: () => this.history.restoreAddressbookSnapshot(),
            getOnQRCode: () => this.callbacks.onQRCode,
            getOnReady: () => this.callbacks.onReady,
            getOnPushNameChanged: () => this.callbacks.onPushNameChanged,
            getOnDisconnected: () => this.callbacks.onDisconnected,
            getOnReconnecting: () => this.callbacks.onReconnecting,
            getOnError: () => this.callbacks.onError,
            getOnStateChanged: () => this.callbacks.onStateChanged,
            getOnCredentialTeardownStarted: () => this.callbacks.onCredentialTeardownStarted,
            getOnAccountRestriction: () => this.callbacks.onAccountRestriction,
        };
        delegates.events = this.events = new baileys_events_1.BaileysEvents(host);
        this.groups = new baileys_groups_1.BaileysGroups(host);
        this.messaging = new baileys_messaging_1.BaileysMessaging(host);
        this.contacts = new baileys_contacts_1.BaileysContacts(host);
        this.statusOps = new baileys_status_1.BaileysStatus(host);
        this.channels = new baileys_channels_1.BaileysChannels(host);
        this.catalog = new baileys_catalog_1.BaileysCatalog(host);
        this.history = new baileys_history_1.BaileysHistory(host);
        this.lifecycle = new baileys_lifecycle_1.BaileysLifecycle(host);
    }
    async initialize(callbacks) {
        this.callbacks = callbacks;
        await (0, baileys_messaging_1.blockSvgDecoding)();
        return this.lifecycle.initialize();
    }
    disconnect() {
        return this.lifecycle.disconnect();
    }
    async logout(options) {
        return this.lifecycle.logout(options);
    }
    destroy() {
        return this.lifecycle.destroy();
    }
    forceDestroy() {
        return this.lifecycle.forceDestroy();
    }
    getStatus() {
        return this.lifecycle.getStatus();
    }
    async probeLiveness() {
        return this.lifecycle.probeLiveness();
    }
    getQRCode() {
        return this.lifecycle.getQRCode();
    }
    async requestPairingCode(phoneNumber) {
        return this.lifecycle.requestPairingCode(phoneNumber);
    }
    getPhoneNumber() {
        return this.lifecycle.getPhoneNumber();
    }
    getPushName() {
        return this.lifecycle.getPushName();
    }
    async redeliverInbound(raw) {
        const lib = await this.lifecycle.loadLib();
        if (this.getStatus() !== whatsapp_engine_interface_1.EngineStatus.READY)
            return false;
        return this.events.redeliverInbound((0, baileys_events_1.revivedInbound)(lib, raw));
    }
    async restoreStoredChange(raw) {
        const { messageId, change } = JSON.parse(raw);
        await this.events.restoreStoredChange(messageId, change);
        return true;
    }
    async restoreStoredCopy(raw, revoked, keptAt) {
        const store = this.config.messageStore;
        if (!store)
            return true;
        const msg = (0, baileys_events_1.revivedInbound)(await this.lifecycle.loadLib(), raw);
        const deleted = revoked || (!!msg.key.id && this.events.wasDeletedForEveryone(msg.key.id));
        await store.put(this.config.dbSessionId, deleted ? { ...msg, message: null } : msg, new Date(keptAt));
        return true;
    }
    async sendTextMessage(chatId, text, mentions, options) {
        return this.messaging.sendTextMessage(chatId, text, mentions, options);
    }
    async checkNumberExists(number) {
        return this.messaging.checkNumberExists(number);
    }
    async getNumberId(number) {
        return this.messaging.getNumberId(number);
    }
    async sendChatState(chatId, state) {
        return this.messaging.sendChatState(chatId, state);
    }
    async setOnlinePresence(available) {
        return this.messaging.setOnlinePresence(available);
    }
    async sendImageMessage(chatId, media) {
        return this.messaging.sendImageMessage(chatId, media);
    }
    async sendVideoMessage(chatId, media) {
        return this.messaging.sendVideoMessage(chatId, media);
    }
    async sendAudioMessage(chatId, media) {
        return this.messaging.sendAudioMessage(chatId, media);
    }
    async sendDocumentMessage(chatId, media) {
        return this.messaging.sendDocumentMessage(chatId, media);
    }
    async sendStickerMessage(chatId, media) {
        return this.messaging.sendStickerMessage(chatId, media);
    }
    async sendAlbumMessage(chatId, media, progress) {
        return this.messaging.sendAlbumMessage(chatId, media, progress);
    }
    async sendLocationMessage(chatId, location) {
        return this.messaging.sendLocationMessage(chatId, location);
    }
    async sendContactMessage(chatId, contact) {
        return this.messaging.sendContactMessage(chatId, contact);
    }
    async sendPollMessage(chatId, poll) {
        return this.messaging.sendPollMessage(chatId, poll);
    }
    async replyToMessage(chatId, quotedMsgId, text, mentions, options) {
        return this.messaging.replyToMessage(chatId, quotedMsgId, text, mentions, options);
    }
    async forwardMessage(fromChatId, toChatId, messageId) {
        return this.messaging.forwardMessage(fromChatId, toChatId, messageId);
    }
    async reactToMessage(chatId, messageId, emoji) {
        return this.messaging.reactToMessage(chatId, messageId, emoji);
    }
    async deleteMessage(chatId, messageId, forEveryone = true) {
        return this.messaging.deleteMessage(chatId, messageId, forEveryone);
    }
    async starMessage(chatId, messageId, star) {
        return this.messaging.starMessage(chatId, messageId, star);
    }
    async pinMessage(chatId, messageId, durationSeconds) {
        return this.messaging.pinMessage(chatId, messageId, durationSeconds);
    }
    async unpinMessage(chatId, messageId) {
        return this.messaging.unpinMessage(chatId, messageId);
    }
    async clickButton(chatId, messageId, buttonId, text) {
        return this.messaging.clickButton(chatId, messageId, buttonId, text);
    }
    async editMessage(chatId, messageId, body, mentions) {
        return this.messaging.editMessage(chatId, messageId, body, mentions);
    }
    async getGroups() {
        return this.groups.getGroups();
    }
    async getGroupInfo(groupId) {
        return this.groups.getGroupInfo(groupId);
    }
    async createGroup(name, participants) {
        return this.groups.createGroup(name, participants);
    }
    async addParticipants(groupId, participants) {
        return this.groups.addParticipants(groupId, participants);
    }
    async removeParticipants(groupId, participants) {
        return this.groups.removeParticipants(groupId, participants);
    }
    async promoteParticipants(groupId, participants) {
        return this.groups.promoteParticipants(groupId, participants);
    }
    async demoteParticipants(groupId, participants) {
        return this.groups.demoteParticipants(groupId, participants);
    }
    async leaveGroup(groupId) {
        return this.groups.leaveGroup(groupId);
    }
    async setGroupSubject(groupId, subject) {
        return this.groups.setGroupSubject(groupId, subject);
    }
    async setGroupDescription(groupId, description) {
        return this.groups.setGroupDescription(groupId, description);
    }
    async getGroupInviteCode(groupId) {
        return this.groups.getGroupInviteCode(groupId);
    }
    async revokeGroupInviteCode(groupId) {
        return this.groups.revokeGroupInviteCode(groupId);
    }
    getGroupJoinInfo(inviteCode) {
        return this.groups.getGroupJoinInfo(inviteCode);
    }
    async joinGroupViaInviteCode(inviteCode) {
        return this.groups.joinGroupViaInviteCode(inviteCode);
    }
    async setGroupMessagesAdminsOnly(groupId, adminsOnly) {
        return this.groups.setGroupMessagesAdminsOnly(groupId, adminsOnly);
    }
    async setGroupInfoAdminsOnly(groupId, adminsOnly) {
        return this.groups.setGroupInfoAdminsOnly(groupId, adminsOnly);
    }
    async setGroupMemberAddMode(groupId, mode) {
        return this.groups.setGroupMemberAddMode(groupId, mode);
    }
    async setGroupPicture(groupId, media) {
        return this.groups.setGroupPicture(groupId, media);
    }
    async deleteGroupPicture(groupId) {
        return this.groups.deleteGroupPicture(groupId);
    }
    async setGroupEphemeral(groupId, durationSec) {
        return this.groups.setGroupEphemeral(groupId, durationSec);
    }
    async setGroupMemberLabel(groupId, label) {
        return this.groups.setGroupMemberLabel(groupId, label);
    }
    async getGroupMembershipRequests(groupId) {
        return this.groups.getGroupMembershipRequests(groupId);
    }
    async approveGroupMembershipRequests(groupId, participants) {
        return this.groups.approveGroupMembershipRequests(groupId, participants);
    }
    async rejectGroupMembershipRequests(groupId, participants) {
        return this.groups.rejectGroupMembershipRequests(groupId, participants);
    }
    async getProfilePicture(contactId) {
        return this.contacts.getProfilePicture(contactId);
    }
    async blockContact(contactId) {
        return this.contacts.blockContact(contactId);
    }
    async upsertContact(contactId, firstName, lastName) {
        return this.contacts.upsertContact(contactId, firstName, lastName);
    }
    async deleteContact(contactId) {
        return this.contacts.deleteContact(contactId);
    }
    async unblockContact(contactId) {
        return this.contacts.unblockContact(contactId);
    }
    async getBlockedContacts() {
        return this.contacts.getBlockedContacts();
    }
    async setProfileName(name) {
        return this.contacts.setProfileName(name);
    }
    async setProfileStatus(status) {
        return this.contacts.setProfileStatus(status);
    }
    async deleteProfilePicture() {
        return this.contacts.deleteProfilePicture();
    }
    async setProfilePicture(media) {
        return this.contacts.setProfilePicture(media);
    }
    async getContacts() {
        return this.contacts.getContacts();
    }
    async getContactById(contactId) {
        return this.contacts.getContactById(contactId);
    }
    async resolveContactPhone(contactId) {
        return this.contacts.resolveContactPhone(contactId);
    }
    async getContactLid(number) {
        return this.contacts.getContactLid(number);
    }
    async getChats() {
        return this.contacts.getChats();
    }
    async subscribeToPresence(chatId) {
        return this.messaging.subscribeToPresence(chatId);
    }
    async sendSeen(chatId, messageIds, authors, stored) {
        return this.contacts.sendSeen(chatId, messageIds, authors, stored);
    }
    async markUnread(chatId, stored) {
        return this.contacts.markUnread(chatId, stored);
    }
    async deleteChat(chatId, stored) {
        return this.contacts.deleteChat(chatId, stored);
    }
    async muteChat(chatId, muteUntil) {
        return this.contacts.muteChat(chatId, muteUntil);
    }
    async pinChat(chatId, pin) {
        return this.contacts.pinChat(chatId, pin);
    }
    async archiveChat(chatId, archive, stored) {
        return this.contacts.archiveChat(chatId, archive, stored);
    }
    async clearChatMessages(chatId, stored) {
        return this.contacts.clearChatMessages(chatId, stored);
    }
    getMessageReactions(_chatId, _messageId) {
        return this.unsupported('getMessageReactions');
    }
    getMessageReceipts(_chatId, _messageId) {
        return this.unsupported('getMessageReceipts');
    }
    getChatsByLabel(_labelId) {
        return this.unsupported('getChatsByLabel');
    }
    votePoll(_chatId, _pollMessageId, _options) {
        return this.unsupported('votePoll');
    }
    getChatHistory(_chatId, _limit, _includeMedia, _mediaMaxBytes, _signal) {
        return this.unsupported('getChatHistory');
    }
    getLabels() {
        return this.unsupported('getLabels');
    }
    getLabelById(_labelId) {
        return this.unsupported('getLabelById');
    }
    getChatLabels(_chatId) {
        return this.unsupported('getChatLabels');
    }
    assertLabelable(chatId) {
        if ((0, wa_id_1.isChannelJid)(chatId)) {
            throw new chat_labels_unsupported_error_1.ChatLabelsUnsupportedError('Channels do not support chat labels.');
        }
    }
    async addLabelToChat(chatId, labelId) {
        this.ensureReady();
        this.assertLabelable(chatId);
        const socket = this.sock;
        const jid = await this.contacts.confirmedChatJid(chatId);
        this.ensureReady();
        if (this.sock !== socket)
            throw new engine_not_ready_error_1.EngineNotReadyError();
        await (0, baileys_query_deadline_1.withQueryDeadline)(socket.addChatLabel(jid, labelId), baileys_query_deadline_1.BAILEYS_QUERY_BUDGET_MS, 'WhatsApp did not confirm the chat label add in time');
    }
    async removeLabelFromChat(chatId, labelId) {
        this.ensureReady();
        this.assertLabelable(chatId);
        const socket = this.sock;
        const jid = await this.contacts.confirmedChatJid(chatId);
        this.ensureReady();
        if (this.sock !== socket)
            throw new engine_not_ready_error_1.EngineNotReadyError();
        await (0, baileys_query_deadline_1.withQueryDeadline)(socket.removeChatLabel(jid, labelId), baileys_query_deadline_1.BAILEYS_QUERY_BUDGET_MS, 'WhatsApp did not confirm the chat label removal in time');
    }
    async upsertLabel(label) {
        this.ensureReady();
        await (0, baileys_query_deadline_1.withQueryDeadline)(this.sock.addLabel(this.ownJidForAppState(), { id: label.id, name: label.name, color: label.color }), baileys_query_deadline_1.BAILEYS_QUERY_BUDGET_MS, 'WhatsApp did not confirm the label save in time');
    }
    async deleteLabel(labelId) {
        this.ensureReady();
        await (0, baileys_query_deadline_1.withQueryDeadline)(this.sock.addLabel(this.ownJidForAppState(), { id: labelId, deleted: true }), baileys_query_deadline_1.BAILEYS_QUERY_BUDGET_MS, 'WhatsApp did not confirm the label delete in time');
    }
    ownJidForAppState() {
        return this.sock?.user?.id ?? 'status@broadcast';
    }
    createChannel(name, description) {
        return this.channels.createChannel(name, description);
    }
    deleteChannel(channelId) {
        return this.channels.deleteChannel(channelId);
    }
    muteChannel(channelId, mute) {
        return this.channels.muteChannel(channelId, mute);
    }
    demoteChannelAdmin(channelId, userId) {
        return this.channels.demoteChannelAdmin(channelId, userId);
    }
    transferChannelOwnership(channelId, newOwnerId) {
        return this.channels.transferChannelOwnership(channelId, newOwnerId);
    }
    getSubscribedChannels() {
        return this.unsupported('getSubscribedChannels');
    }
    async getChannelById(channelId) {
        return this.channels.getChannelById(channelId);
    }
    async subscribeToChannel(inviteCode) {
        return this.channels.subscribeToChannel(inviteCode);
    }
    async unsubscribeFromChannel(channelId) {
        return this.channels.unsubscribeFromChannel(channelId);
    }
    getChannelMessages(_channelId, _limit) {
        return this.unsupported('getChannelMessages');
    }
    getContactStatuses() {
        return this.unsupported('getContactStatuses');
    }
    getContactStatus(_contactId) {
        return this.unsupported('getContactStatus');
    }
    postTextStatus(text, options) {
        return this.statusOps.postTextStatus(text, options);
    }
    postImageStatus(media, options) {
        return this.statusOps.postImageStatus(media, options);
    }
    postVideoStatus(media, options) {
        return this.statusOps.postVideoStatus(media, options);
    }
    postVoiceStatus(media, options) {
        return this.statusOps.postVoiceStatus(media, options);
    }
    async deleteStatus(statusId) {
        return this.statusOps.deleteStatus(statusId);
    }
    getCatalog() {
        return this.catalog.getCatalog();
    }
    getProducts(options) {
        return this.catalog.getProducts(options);
    }
    getProduct(productId) {
        return this.catalog.getProduct(productId);
    }
    async sendProduct(chatId, productId, body) {
        const sock = this.ensureReadySocket();
        const product = await this.catalog.getProduct(productId, sock).catch((error) => {
            this.ensureReadySocket(sock);
            if (error instanceof engine_not_ready_error_1.EngineNotReadyError)
                throw (0, engine_not_sent_error_1.markNothingSent)(error);
            if (error instanceof engine_refused_error_1.EngineRefusedError)
                throw (0, engine_not_sent_error_1.markNothingSent)(new common_1.ForbiddenException(error.message));
            if (error instanceof engine_transport_error_1.EngineTransportError)
                throw new engine_not_sent_error_1.EngineNotSentError(error.message);
            throw (0, engine_not_sent_error_1.markNothingSent)((0, baileys_messaging_1.mapSendRefusal)(error));
        });
        this.ensureReadySocket(sock);
        if (!product) {
            throw (0, engine_not_sent_error_1.markNothingSent)(new common_1.NotFoundException(`Product ${productId} not found in the session catalog`));
        }
        return this.messaging.sendProductMessage(chatId, product, body, sock);
    }
    sendCatalog(_chatId, _body) {
        return this.unsupported('sendCatalog');
    }
    createCallLink(type, startTime) {
        return this.messaging.createCallLink(type, startTime);
    }
    async rejectCall(callId) {
        return this.events.rejectCall(callId);
    }
    ensureReadySocket(expected) {
        try {
            this.ensureReady();
        }
        catch (error) {
            throw (0, engine_not_sent_error_1.markNothingSent)(error);
        }
        if (!this.sock || (expected && this.sock !== expected)) {
            throw (0, engine_not_sent_error_1.markNothingSent)(new engine_not_ready_error_1.EngineNotReadyError());
        }
        return this.sock;
    }
    normalizedSelfJid() {
        const phone = this.extractPhone(this.sock?.user?.id);
        return phone ? `${phone}@s.whatsapp.net` : '';
    }
    unsupported(method) {
        return Promise.reject(new engine_not_supported_error_1.EngineNotSupportedError(method));
    }
    ensureReady() {
        this.lifecycle.ensureReady();
    }
    extractPhone(id) {
        if (!id) {
            return null;
        }
        return id.split(':')[0].split('@')[0] || null;
    }
}
exports.BaileysAdapter = BaileysAdapter;
//# sourceMappingURL=baileys.adapter.js.map