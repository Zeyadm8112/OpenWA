"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WwebjsGroups = void 0;
exports.extractLinkedParentJID = extractLinkedParentJID;
exports.revokeInviteInPage = revokeInviteInPage;
exports.readInviteCodeInPage = readInviteCodeInPage;
exports.joinInviteInPage = joinInviteInPage;
exports.readInviteInfoInPage = readInviteInfoInPage;
exports.readInviteSenderInPage = readInviteSenderInPage;
exports.deleteGroupPictureInPage = deleteGroupPictureInPage;
exports.normalizeWwebjsMemberAddMode = normalizeWwebjsMemberAddMode;
exports.normalizeWwebjsRequestMethod = normalizeWwebjsRequestMethod;
exports.readSelfLidInPage = readSelfLidInPage;
const common_1 = require("@nestjs/common");
const whatsapp_web_js_types_1 = require("../types/whatsapp-web-js.types");
const wa_id_1 = require("../identity/wa-id");
const engine_not_ready_error_1 = require("../../common/errors/engine-not-ready.error");
const engine_page_reloading_error_1 = require("../../common/errors/engine-page-reloading.error");
const engine_refused_error_1 = require("../../common/errors/engine-refused.error");
const engine_transport_error_1 = require("../../common/errors/engine-transport.error");
const engine_not_supported_error_1 = require("../../common/errors/engine-not-supported.error");
const group_not_found_error_1 = require("../../common/errors/group-not-found.error");
const invalid_invite_code_error_1 = require("../../common/errors/invalid-invite-code.error");
const wwebjs_messaging_1 = require("./wwebjs-messaging");
const wwebjs_host_1 = require("./wwebjs-host");
const wwebjs_lifecycle_1 = require("./wwebjs-lifecycle");
const wwebjs_chats_1 = require("./wwebjs-chats");
const wwebjs_page_writes_1 = require("./wwebjs-page-writes");
function extractLinkedParentJID(groupMetadata) {
    const candidate = groupMetadata?.parentGroup ?? groupMetadata?.linkedParentGroup ?? groupMetadata?.linkedParent ?? null;
    if (!candidate) {
        return null;
    }
    return (0, whatsapp_web_js_types_1.readWid)(candidate) ?? null;
}
async function revokeInviteInPage(chatId) {
    const w = window;
    const find = (name) => {
        try {
            return w.require(name);
        }
        catch (err) {
            if (typeof w.require !== 'function')
                throw err;
            return undefined;
        }
    };
    let job;
    for (const name of ['WAWebGroupInviteJob', 'WAWebGroupQueryJob']) {
        const found = find(name);
        if (typeof found?.resetGroupInviteCode === 'function') {
            job = found;
            break;
        }
    }
    const wids = find('WAWebWidFactory');
    if (!job || typeof wids?.createWid !== 'function')
        return 'missing';
    try {
        const res = await job.resetGroupInviteCode(wids.createWid(chatId));
        return { status: 200, code: res?.code };
    }
    catch (err) {
        const refusal = err;
        if (refusal?.name === 'ServerStatusCodeError') {
            return { status: typeof refusal.status === 'number' ? refusal.status : 403 };
        }
        throw err;
    }
}
async function readInviteCodeInPage(chatId) {
    const w = window;
    let job;
    try {
        job = w.require('WAWebMexFetchGroupInviteCodeJob');
    }
    catch (err) {
        if (typeof w.require !== 'function')
            throw err;
    }
    if (typeof job?.fetchMexGroupInviteCode !== 'function')
        return 'missing';
    try {
        const res = await job.fetchMexGroupInviteCode(chatId);
        return { status: 200, code: typeof res === 'string' ? res : res?.code };
    }
    catch (err) {
        const refusal = err;
        if (typeof refusal?.name === 'string' && refusal.name.endsWith('ServerStatusCodeError')) {
            return { status: typeof refusal.status === 'number' ? refusal.status : 403 };
        }
        if (typeof refusal?.message === 'string' && /\[MEX\]\[GROUP\][^\n]*invite code is null/.test(refusal.message)) {
            return { status: 200 };
        }
        throw err;
    }
}
async function joinInviteInPage(inviteCode) {
    const w = window;
    let job;
    try {
        job = w.require('WAWebGroupInviteJob');
    }
    catch (err) {
        if (typeof w.require !== 'function')
            throw err;
    }
    if (typeof job?.joinGroupViaInvite !== 'function')
        return 'missing';
    try {
        const res = await job.joinGroupViaInvite(inviteCode);
        return { gid: res?.gid?._serialized || res?.gid?.$1 };
    }
    catch (err) {
        const failure = err;
        if (failure?.name === 'UnexpectedJoinGroupViaInviteResponse' && failure.membershipApprovalMode === true) {
            return { requested: true };
        }
        if (typeof failure?.name === 'string' && failure.name.endsWith('ServerStatusCodeError')) {
            return { status: typeof failure.status === 'number' ? failure.status : 403 };
        }
        throw err;
    }
}
async function readInviteInfoInPage(inviteCode) {
    const w = window;
    let job;
    try {
        job = w.require('WAWebGroupQueryJob');
    }
    catch (err) {
        if (typeof w.require !== 'function')
            throw err;
    }
    if (typeof job?.queryGroupInvite !== 'function')
        return 'missing';
    try {
        return { status: 200, info: await job.queryGroupInvite(inviteCode) };
    }
    catch (err) {
        const failure = err;
        if (typeof failure?.name === 'string' && failure.name.endsWith('ServerStatusCodeError')) {
            if (failure.status === 500 && failure.message === '')
                return { status: 404 };
            return { status: typeof failure.status === 'number' ? failure.status : 404 };
        }
        throw err;
    }
}
const NO_INVITE_JOB_ERRORS = [
    /Cannot read properties of undefined \(reading '(?:fetchMexGroupInviteCode|queryGroupInviteCode)'\)/,
    /\.(?:fetchMexGroupInviteCode|queryGroupInviteCode) is not a function/,
    /Requiring unknown module "%s"/,
];
function readInviteSenderInPage() {
    let messages;
    try {
        messages = window.require('WAWebChatSendMessages');
    }
    catch (err) {
        if (typeof window.require !== 'function')
            throw err;
    }
    return typeof messages?.sendGroupInviteMessage === 'function';
}
async function deleteGroupPictureInPage(chatId) {
    const w = window;
    const find = (name) => {
        try {
            return w.require(name);
        }
        catch (err) {
            if (typeof w.require !== 'function')
                throw err;
            return undefined;
        }
    };
    const bridge = find('WAWebContactProfilePicThumbBridge');
    const wids = find('WAWebWidFactory');
    if (typeof bridge?.requestDeletePicture !== 'function' || typeof wids?.createWid !== 'function')
        return 'missing';
    try {
        await bridge.requestDeletePicture(wids.createWid(chatId));
        return 200;
    }
    catch (err) {
        const refusal = err;
        if (refusal?.name === 'ServerStatusCodeError' && typeof refusal.status === 'number')
            return refusal.status;
        throw err;
    }
}
function normalizeWwebjsMemberAddMode(raw) {
    if (raw === 'admin_add')
        return 'admins';
    if (raw === 'all_member_add')
        return 'all';
    if (raw === true)
        return 'admins';
    if (raw === false)
        return 'all';
    return undefined;
}
function normalizeWwebjsRequestMethod(raw) {
    if (raw === 'InviteLink')
        return 'invite_link';
    if (raw === 'NonAdminAdd')
        return 'non_admin_add';
    if (raw === 'LinkedGroupJoin')
        return 'linked_group_join';
    return undefined;
}
function readSelfLidInPage() {
    const w = window;
    if (typeof w.require !== 'function')
        return { ok: false };
    try {
        const prefs = w.require('WAWebUserPrefsMeUser');
        if (typeof prefs?.getMaybeMeLidUser !== 'function')
            return { ok: false };
        const lid = prefs.getMaybeMeLidUser();
        const serialized = lid?._serialized ?? lid?.$1 ?? null;
        return { ok: true, lid: typeof serialized === 'string' && serialized.length > 0 ? serialized : null };
    }
    catch {
        return { ok: false };
    }
}
function matchesSelfId(id, selfIds) {
    if (!id)
        return false;
    if (selfIds.has(id))
        return true;
    const parsed = (0, wa_id_1.parseWaId)(id);
    if (parsed.kind === 'user')
        return selfIds.has(`${parsed.userPart}@c.us`);
    if (parsed.kind === 'lid')
        return selfIds.has(`${parsed.userPart}@lid`);
    return false;
}
class WwebjsGroups {
    host;
    selfLidCache = new WeakMap();
    constructor(host) {
        this.host = host;
    }
    client() {
        return this.host.getClient();
    }
    async resolveSelfIds(client, participantIds, context, findPersistedLids, pageLookupState) {
        const selfIds = new Set();
        const addLid = (raw) => {
            if (!raw)
                return;
            selfIds.add(raw);
            const lidUser = (0, wa_id_1.userPart)(raw);
            if (lidUser)
                selfIds.add(`${lidUser}@lid`);
        };
        const info = client.info;
        const selfWid = (0, whatsapp_web_js_types_1.readWid)(info?.wid);
        if (selfWid) {
            selfIds.add(selfWid);
        }
        const parsedWid = selfWid ? (0, wa_id_1.parseWaId)(selfWid) : undefined;
        const phone = (parsedWid?.kind === 'user' ? parsedWid.userPart : undefined) ??
            (typeof info?.wid?.user === 'string' && info.wid.user ? info.wid.user : undefined);
        if (phone) {
            selfIds.add(`${phone}@c.us`);
            selfIds.add(`${phone}@s.whatsapp.net`);
        }
        addLid((0, whatsapp_web_js_types_1.readWid)(info?.lid));
        const lidStore = this.host.config?.lidMappingStore;
        if (phone && lidStore) {
            for (const lid of lidStore.lidsForPhone(phone)) {
                addLid(lid);
            }
        }
        const cachedLid = this.selfLidCache.get(client);
        if (cachedLid) {
            addLid(cachedLid);
        }
        const hasMatch = () => participantIds.some(id => matchesSelfId(id, selfIds));
        const hasLidParticipant = participantIds.some(id => (0, wa_id_1.parseWaId)(id).kind === 'lid');
        if (!hasLidParticipant || hasMatch()) {
            return selfIds;
        }
        if (phone && (findPersistedLids || lidStore?.findLidsForPhone)) {
            const persistedLids = await (findPersistedLids ? findPersistedLids(phone) : lidStore.findLidsForPhone(phone)).catch(() => []);
            for (const lid of persistedLids) {
                addLid(lid);
            }
            if (hasMatch()) {
                return selfIds;
            }
        }
        if (!this.selfLidCache.has(client) && !pageLookupState?.attempted) {
            const page = client.pupPage;
            if (typeof page?.evaluate === 'function') {
                if (pageLookupState)
                    pageLookupState.attempted = true;
                const since = (0, wwebjs_host_1.navigationsSeen)(this.host);
                let result = { ok: false };
                try {
                    const raw = await page.evaluate(readSelfLidInPage);
                    if (raw && typeof raw === 'object' && 'ok' in raw) {
                        const parsed = raw;
                        result = parsed.ok
                            ? { ok: true, lid: typeof parsed.lid === 'string' && parsed.lid.length > 0 ? parsed.lid : null }
                            : { ok: false };
                    }
                    else if (typeof raw === 'string' && raw.length > 0) {
                        result = { ok: true, lid: raw };
                    }
                }
                catch (error) {
                    if (typeof this.host.isPageTransportError === 'function') {
                        (0, wwebjs_host_1.rethrowIfNavigation)(this.host, error, since);
                        if (this.host.isPageTransportError(error)) {
                            this.host.reportIfPageTransportError(error, context);
                            throw new engine_transport_error_1.EngineTransportError(`Transport died during ${context}`);
                        }
                    }
                    result = { ok: false };
                }
                if (!result.ok || result.lid === null) {
                    (0, wwebjs_host_1.throwIfNavigatedSince)(this.host, since);
                }
                else {
                    this.selfLidCache.set(client, result.lid);
                    addLid(result.lid);
                    if (phone && lidStore) {
                        void Promise.resolve(lidStore.remember((0, wa_id_1.userPart)(result.lid), phone, this.host.config?.sessionId)).catch(() => undefined);
                    }
                }
            }
        }
        return selfIds;
    }
    async getGroups() {
        this.host.ensureReady();
        const client = this.client();
        const chats = await (0, wwebjs_chats_1.listChats)(this.host, 'getGroups');
        const groups = chats.filter(chat => chat.isGroup);
        const lidStore = this.host.config?.lidMappingStore;
        let persistedLidsPromise;
        const findPersistedLids = lidStore?.findLidsForPhone
            ? (phone) => (persistedLidsPromise ??= lidStore.findLidsForPhone(phone).catch(() => []))
            : undefined;
        const pageLookupState = { attempted: false };
        const results = [];
        for (const g of groups) {
            const groupChat = g;
            const participantIds = (groupChat.participants ?? [])
                .map(p => (0, whatsapp_web_js_types_1.readWid)(p.id))
                .filter((id) => id !== undefined);
            const selfIds = await this.resolveSelfIds(client, participantIds, 'getGroups', findPersistedLids, pageLookupState);
            results.push({
                id: g.id._serialized,
                name: g.name,
                participantsCount: groupChat.participants?.length,
                isAdmin: groupChat.participants?.some(p => (p.isAdmin || p.isSuperAdmin) && matchesSelfId((0, whatsapp_web_js_types_1.readWid)(p.id), selfIds)),
                linkedParentJID: extractLinkedParentJID(groupChat.groupMetadata),
            });
        }
        return results;
    }
    async getGroupInfo(groupId) {
        this.host.ensureReady();
        const since = (0, wwebjs_host_1.navigationsSeen)(this.host);
        try {
            const chat = await this.client()
                .getChatById(groupId)
                .catch(error => (0, wwebjs_chats_1.recoverGroupChatById)(this.host, 'getGroupInfo', groupId, error));
            if (!chat?.isGroup) {
                return null;
            }
            const groupChat = chat;
            const participants = (groupChat.participants || [])
                .filter(p => (0, whatsapp_web_js_types_1.readWid)(p.id) !== undefined)
                .map(p => ({
                id: (0, whatsapp_web_js_types_1.readWid)(p.id),
                number: String(p.id.user),
                name: p.name ? String(p.name) : undefined,
                isAdmin: Boolean(p.isAdmin),
                isSuperAdmin: Boolean(p.isSuperAdmin),
            }));
            const creation = groupChat.groupMetadata?.creation;
            const announce = Boolean(groupChat.groupMetadata?.announce);
            const selfIds = await this.resolveSelfIds(this.client(), participants.map(p => p.id), 'getGroupInfo');
            const selfIsAdmin = participants.some(p => (p.isAdmin || p.isSuperAdmin) && matchesSelfId(p.id, selfIds));
            return {
                id: chat.id._serialized,
                name: chat.name,
                description: groupChat.description ? String(groupChat.description) : undefined,
                owner: (0, whatsapp_web_js_types_1.readWid)(groupChat.owner),
                createdAt: typeof creation === 'number' ? creation : undefined,
                participants,
                isReadOnly: announce && !selfIsAdmin,
                isAnnounce: announce,
                announce: groupChat.groupMetadata?.announce,
                locked: groupChat.groupMetadata?.restrict,
                ephemeralSeconds: groupChat.groupMetadata?.ephemeralDuration,
                memberAddMode: normalizeWwebjsMemberAddMode(groupChat.groupMetadata?.memberAddMode),
                linkedParentJID: extractLinkedParentJID(groupChat.groupMetadata),
            };
        }
        catch (error) {
            if (error instanceof engine_not_ready_error_1.EngineNotReadyError || error instanceof engine_transport_error_1.EngineTransportError) {
                throw error;
            }
            (0, wwebjs_host_1.rethrowIfNavigation)(this.host, error, since);
            if (this.host.isPageTransportError(error)) {
                this.host.reportIfPageTransportError(error, 'getGroupInfo');
                throw new engine_transport_error_1.EngineTransportError(`Transport died while reading group ${groupId}`);
            }
            if ((0, wwebjs_lifecycle_1.isProtocolTimeout)(error)) {
                throw new engine_transport_error_1.EngineTransportError(`WhatsApp Web did not answer the read of group ${groupId} in time`);
            }
            this.host.logger.warn(`Failed to get group: ${groupId}`, { error: String(error) });
            return null;
        }
    }
    async createGroup(_name, _participants) {
        this.host.ensureReady();
        throw new engine_not_supported_error_1.EngineNotSupportedError('createGroup');
    }
    async addParticipants(groupId, participants) {
        const chat = await this.requireGroupChat(groupId, 'addParticipants');
        const participantIds = participants.map(wa_id_1.toParticipantWid);
        const invitesWork = await (0, wwebjs_host_1.withPageWrite)(this.host, 'addParticipants', () => this.page().evaluate(readInviteSenderInPage));
        const raw = await (0, wwebjs_host_1.reportPageDeath)(this.host, 'addParticipants', () => invitesWork
            ? chat.addParticipants(participantIds)
            : chat.addParticipants(participantIds, { autoSendInviteV4: false }));
        if (typeof raw === 'string') {
            throw new engine_refused_error_1.EngineRefusedError(raw);
        }
        const results = Object.entries(raw ?? {}).map(([id, r]) => {
            const inviteSent = r.code === 403 && r.isInviteV4Sent === true;
            return {
                id,
                success: r.code === 200 || inviteSent,
                status: r.code,
                message: inviteSent
                    ? 'the participant can only be added by private invitation — invite sent'
                    : r.message || undefined,
            };
        });
        return this.assertParticipantResults('addParticipants', groupId, results);
    }
    async removeParticipants(groupId, participants) {
        return this.runStatusOnlyParticipantOp('removeParticipants', groupId, participants);
    }
    async promoteParticipants(groupId, participants) {
        return this.runStatusOnlyParticipantOp('promoteParticipants', groupId, participants);
    }
    async demoteParticipants(groupId, participants) {
        return this.runStatusOnlyParticipantOp('demoteParticipants', groupId, participants);
    }
    async runStatusOnlyParticipantOp(op, groupId, participants) {
        const chat = await this.requireGroupChat(groupId, op);
        await this.refuseNonAdmin(chat, op, groupId);
        const participantIds = participants.map(wa_id_1.toParticipantWid);
        const res = await this.runParticipantBatch(op, groupId, chat, participantIds);
        if (res?.status !== 200) {
            throw new engine_refused_error_1.EngineRefusedError(`${op} refused for group ${groupId} (status ${res?.status ?? 'unknown'})`);
        }
        const matched = Array.isArray(res.matched) && res.matched.length === participantIds.length ? res.matched : null;
        const results = participantIds.map((id, i) => {
            const resolved = matched ? matched[i] === true : true;
            return {
                id,
                success: resolved,
                status: resolved ? 200 : 404,
                message: resolved
                    ? 'confirmed with the batch — wwebjs reports no per-participant outcome'
                    : 'not a member of this group — WhatsApp was not asked to act on this participant',
            };
        });
        return this.assertParticipantResults(op, groupId, results);
    }
    async runParticipantBatch(op, groupId, chat, participantIds) {
        try {
            return await (0, wwebjs_host_1.reportPageDeath)(this.host, op, () => chat[op](participantIds));
        }
        catch (error) {
            if (/expected at least 1 children/.test(error?.message ?? '')) {
                throw new engine_refused_error_1.EngineRefusedError(`${op}: none of the requested participants is a member of group ${groupId}`);
            }
            throw error;
        }
    }
    assertParticipantResults(op, groupId, results) {
        if (results.length === 0) {
            throw new engine_refused_error_1.EngineRefusedError(`${op} returned no per-participant outcome for group ${groupId}`);
        }
        if (results.every(r => !r.success)) {
            const detail = results.map(r => `${r.id} (${r.status ?? '?'})`).join(', ');
            throw new engine_refused_error_1.EngineRefusedError(`${op} failed for all ${results.length} participant(s) in group ${groupId}: ${detail}`);
        }
        return results;
    }
    async leaveGroup(groupId) {
        const chat = await this.requireGroupChat(groupId, 'leaveGroup');
        await (0, wwebjs_host_1.reportPageDeath)(this.host, 'leaveGroup', () => chat.leave());
    }
    page() {
        return this.client().pupPage;
    }
    async write(op, request, what, refusal, unsupported, unchanged = 'changed nothing') {
        const answer = await (0, wwebjs_host_1.withPageWrite)(this.host, op, () => this.page().evaluate(wwebjs_page_writes_1.runWriteInPage, request));
        if (answer === 'no-helpers')
            throw new engine_page_reloading_error_1.EnginePageReloadingError();
        if (answer === 'missing')
            throw unsupported();
        (0, wwebjs_page_writes_1.settleWriteStatus)(answer.status, {
            request: what,
            nothing: unchanged,
            refused: (status, local) => local
                ? `${refusal}: the page says this account may not change it, nothing was sent`
                : `${refusal}: WhatsApp refused it (${status}), as when admin rights are required`,
        }, answer.local);
    }
    async setGroupSubject(groupId, subject) {
        await this.requireGroupChat(groupId, 'setGroupSubject');
        await this.write('setGroupSubject', { kind: 'subject', chatId: groupId, subject }, `the subject change for group ${groupId}`, `Failed to set the subject for group ${groupId}`, () => new engine_not_supported_error_1.EngineNotSupportedError('setGroupSubject(no write job on this build)'));
    }
    async setGroupDescription(groupId, description) {
        await this.requireGroupChat(groupId, 'setGroupDescription');
        await this.write('setGroupDescription', { kind: 'description', chatId: groupId, description }, `the description change for group ${groupId}`, `Failed to set the description for group ${groupId}`, () => new engine_not_supported_error_1.EngineNotSupportedError('setGroupDescription(no write job on this build)'));
    }
    async getGroupInviteCode(groupId) {
        const chat = await this.requireGroupChat(groupId, 'getGroupInviteCode');
        const since = (0, wwebjs_host_1.navigationsSeen)(this.host);
        const answer = await (0, wwebjs_host_1.withPageWrite)(this.host, 'getGroupInviteCode', () => this.page().evaluate(readInviteCodeInPage, groupId));
        let inviteCode;
        if (answer === 'missing') {
            inviteCode = await (0, wwebjs_host_1.withPageWrite)(this.host, 'getGroupInviteCode', () => chat.getInviteCode()).catch((error) => {
                const message = error instanceof Error ? error.message : String(error);
                if (!NO_INVITE_JOB_ERRORS.some(pattern => pattern.test(message)))
                    throw error;
                (0, wwebjs_host_1.rethrowIfNavigation)(this.host, error, since);
                throw new engine_not_supported_error_1.EngineNotSupportedError('getGroupInviteCode(no invite code job on this build)');
            });
        }
        else {
            (0, wwebjs_page_writes_1.settleWriteStatus)(answer.status, {
                request: `the invite code read for group ${groupId}`,
                nothing: 'gave no code',
                refused: refusedWith => `Failed to get the invite code for group ${groupId}: WhatsApp refused it (${refusedWith}), as when admin ` +
                    'rights are required',
            });
            inviteCode = answer.code;
        }
        if (!inviteCode) {
            throw new engine_refused_error_1.EngineRefusedError(`Failed to get the invite code for group ${groupId} — admin rights required`);
        }
        this.host.logger.debug('Got group invite code', { groupId });
        return inviteCode;
    }
    async revokeGroupInviteCode(groupId) {
        await this.requireGroupChat(groupId, 'revokeGroupInviteCode');
        const since = (0, wwebjs_host_1.navigationsSeen)(this.host);
        const answer = await (0, wwebjs_host_1.reportPageDeath)(this.host, 'revokeGroupInviteCode', () => this.page().evaluate(revokeInviteInPage, groupId)).catch((error) => {
            if ((0, wwebjs_lifecycle_1.isMissingRequireError)(error))
                throw new engine_page_reloading_error_1.EnginePageReloadingError();
            throw error;
        });
        if (answer === 'missing') {
            (0, wwebjs_host_1.throwIfNavigatedSince)(this.host, since);
            throw new engine_not_supported_error_1.EngineNotSupportedError('revokeGroupInviteCode(no reset job on this build)');
        }
        (0, wwebjs_page_writes_1.settleWriteStatus)(answer.status, {
            request: `the invite code revoke for group ${groupId}`,
            nothing: 'kept the current code',
            refused: refusedWith => `Failed to revoke the invite code for group ${groupId}: WhatsApp refused it (${refusedWith}), as when admin ` +
                'rights are required',
        });
        if (!answer.code) {
            throw new engine_refused_error_1.EngineRefusedError(`Failed to revoke the invite code for group ${groupId} — admin rights required`);
        }
        this.host.logger.debug('Revoked group invite code, new code generated', { groupId });
        return answer.code;
    }
    async getGroupJoinInfo(inviteCode) {
        this.host.ensureReady();
        let answer;
        const since = (0, wwebjs_host_1.navigationsSeen)(this.host);
        try {
            answer = await this.page().evaluate(readInviteInfoInPage, inviteCode);
        }
        catch (error) {
            (0, wwebjs_host_1.rethrowIfNavigation)(this.host, error, since);
            if (this.host.isPageTransportError(error)) {
                this.host.reportIfPageTransportError(error, 'getGroupJoinInfo');
                throw new engine_transport_error_1.EngineTransportError(`Transport died while previewing invite ${inviteCode}`);
            }
            if ((0, wwebjs_lifecycle_1.isProtocolTimeout)(error)) {
                throw new engine_transport_error_1.EngineTransportError(`WhatsApp Web did not answer the preview of invite ${inviteCode} in time`);
            }
            this.host.logger.debug('The invite preview was rejected; treating the invite as not found', {
                error: error instanceof Error ? error.message : String(error),
            });
            throw new group_not_found_error_1.GroupNotFoundError(inviteCode);
        }
        if (answer === 'missing') {
            (0, wwebjs_host_1.throwIfNavigatedSince)(this.host, since);
            throw new engine_not_supported_error_1.EngineNotSupportedError('getGroupJoinInfo(no invite preview job on this build)');
        }
        (0, wwebjs_page_writes_1.settleWriteStatus)(answer.status, {
            request: `the preview of invite ${inviteCode}`,
            nothing: 'returned no group',
            refused: () => {
                throw new group_not_found_error_1.GroupNotFoundError(inviteCode);
            },
        });
        const raw = answer.info;
        const id = (0, whatsapp_web_js_types_1.readWid)(raw?.id);
        if (!id) {
            throw new group_not_found_error_1.GroupNotFoundError(inviteCode);
        }
        const owner = (0, whatsapp_web_js_types_1.readWid)(raw?.owner);
        const count = typeof raw?.size === 'number' ? raw.size : raw?.participants?.length;
        return {
            id,
            name: String(raw?.subject ?? ''),
            ...(raw?.desc ? { description: String(raw.desc) } : {}),
            ...(owner ? { owner } : {}),
            ...(typeof raw?.creation === 'number' ? { createdAt: raw.creation } : {}),
            ...(typeof count === 'number' ? { participantCount: count } : {}),
        };
    }
    async joinGroupViaInviteCode(inviteCode) {
        this.host.ensureReady();
        let answer;
        const since = (0, wwebjs_host_1.navigationsSeen)(this.host);
        try {
            answer = await this.page().evaluate(joinInviteInPage, inviteCode);
        }
        catch (error) {
            if (this.host.isPageTransportError(error)) {
                this.host.reportIfPageTransportError(error, 'joinGroupViaInviteCode');
                throw new engine_transport_error_1.EngineTransportError('Transport died while accepting the group invite');
            }
            if ((0, wwebjs_lifecycle_1.isProtocolTimeout)(error)) {
                throw new engine_transport_error_1.EngineTransportError('WhatsApp Web did not answer the group invite acceptance in time');
            }
            if ((0, wwebjs_lifecycle_1.isNavigationError)(error, (0, wwebjs_host_1.navigationsSeen)(this.host) !== since)) {
                throw new engine_transport_error_1.EngineTransportError('WhatsApp Web reloaded its page during the group invite acceptance');
            }
            this.host.logger.warn(`Failed to accept group invite: ${String(error)}`);
        }
        if (answer === 'missing') {
            (0, wwebjs_host_1.throwIfNavigatedSince)(this.host, since);
            throw new engine_not_supported_error_1.EngineNotSupportedError('joinGroupViaInviteCode(no join job on this build)');
        }
        if (answer?.requested) {
            throw new common_1.BadRequestException('could not join the group: it needs an admin to approve new members, and a request to join was sent');
        }
        if (answer?.status !== undefined) {
            this.host.logger.warn('WhatsApp answered the group join with a status', { status: answer.status });
            (0, wwebjs_page_writes_1.settleWriteStatus)(answer.status, {
                request: 'the group join',
                nothing: 'joined nothing',
                refused: () => {
                    throw new invalid_invite_code_error_1.InvalidInviteCodeError();
                },
            });
        }
        const groupId = answer?.gid;
        if (!groupId) {
            throw new invalid_invite_code_error_1.InvalidInviteCodeError();
        }
        this.host.logger.debug('Joined group via invite code', { groupId });
        return groupId;
    }
    async requireGroupChat(groupId, context) {
        this.host.ensureReady();
        const chat = await (0, wwebjs_host_1.withPageWrite)(this.host, context, () => this.client()
            .getChatById(groupId)
            .catch(error => (0, wwebjs_chats_1.recoverGroupChatById)(this.host, context, groupId, error)));
        if (!chat?.isGroup) {
            throw new group_not_found_error_1.GroupNotFoundError(groupId);
        }
        this.host.ensureReady();
        return chat;
    }
    async refuseNonAdmin(chat, op, groupId) {
        const participantIds = (chat.participants ?? [])
            .map(p => (0, whatsapp_web_js_types_1.readWid)(p.id))
            .filter((id) => id !== undefined);
        const selfIds = await this.resolveSelfIds(this.client(), participantIds, op);
        this.host.ensureReady();
        const me = selfIds.size === 0 ? undefined : chat.participants?.find(p => matchesSelfId((0, whatsapp_web_js_types_1.readWid)(p.id), selfIds));
        if (me && !me.isAdmin && !me.isSuperAdmin) {
            throw new engine_refused_error_1.EngineRefusedError(`${op} refused for group ${groupId}: this account is not an admin of the group`);
        }
    }
    async setGroupMessagesAdminsOnly(groupId, adminsOnly) {
        await this.requireGroupChat(groupId, 'setGroupMessagesAdminsOnly');
        await this.write('setGroupMessagesAdminsOnly', { kind: 'property', chatId: groupId, property: 'announcement', value: adminsOnly ? 1 : 0 }, `the messages-admins-only change for group ${groupId}`, `Failed to update the messages-admins-only setting for group ${groupId}`, () => new engine_not_supported_error_1.EngineNotSupportedError('setGroupMessagesAdminsOnly(no write job on this build)'));
    }
    async setGroupPicture(groupId, media) {
        await this.requireGroupChat(groupId, 'setGroupPicture');
        const picture = await (0, wwebjs_messaging_1.toMessageMedia)(media, this.host.config.proxy?.url);
        this.host.ensureReady();
        await this.write('setGroupPicture', { kind: 'picture', chatId: groupId, picture }, `the picture change for group ${groupId}`, `Failed to set the picture for group ${groupId}`, () => new engine_not_supported_error_1.EngineNotSupportedError('setGroupPicture(no write job on this build)'));
    }
    async deleteGroupPicture(groupId) {
        await this.requireGroupChat(groupId, 'deleteGroupPicture');
        const since = (0, wwebjs_host_1.navigationsSeen)(this.host);
        const status = await (0, wwebjs_host_1.withPageWrite)(this.host, 'deleteGroupPicture', () => this.page().evaluate(deleteGroupPictureInPage, groupId));
        if (status === 'missing') {
            (0, wwebjs_host_1.throwIfNavigatedSince)(this.host, since);
            throw new engine_not_supported_error_1.EngineNotSupportedError('deleteGroupPicture(no picture delete job on this build)');
        }
        this.host.logger.debug('WhatsApp answered the group picture delete', { groupId, status });
        (0, wwebjs_page_writes_1.settleWriteStatus)(status, {
            request: `the picture delete for group ${groupId}`,
            nothing: 'removed nothing',
            refused: refusedWith => `Failed to delete the picture for group ${groupId}: WhatsApp refused it (${refusedWith}), as when admin rights ` +
                'are required',
        });
    }
    async setGroupMemberAddMode(groupId, mode) {
        await this.requireGroupChat(groupId, 'setGroupMemberAddMode');
        await this.write('setGroupMemberAddMode', { kind: 'property', chatId: groupId, property: 'member_add_mode', value: mode === 'admins' ? 0 : 1 }, `the member-add-mode change for group ${groupId}`, `Failed to update the member-add-mode setting for group ${groupId}`, () => new engine_not_supported_error_1.EngineNotSupportedError('setGroupMemberAddMode(no write job on this build)'), 'it may have been applied in part');
    }
    async setGroupInfoAdminsOnly(groupId, adminsOnly) {
        await this.requireGroupChat(groupId, 'setGroupInfoAdminsOnly');
        await this.write('setGroupInfoAdminsOnly', { kind: 'property', chatId: groupId, property: 'restrict', value: adminsOnly ? 1 : 0 }, `the info-admins-only change for group ${groupId}`, `Failed to update the info-admins-only setting for group ${groupId}`, () => new engine_not_supported_error_1.EngineNotSupportedError('setGroupInfoAdminsOnly(no write job on this build)'));
    }
    async setGroupEphemeral(_groupId, _durationSec) {
        this.host.ensureReady();
        throw new engine_not_supported_error_1.EngineNotSupportedError('setGroupEphemeral');
    }
    async setGroupMemberLabel(_groupId, _label) {
        this.host.ensureReady();
        throw new engine_not_supported_error_1.EngineNotSupportedError('setGroupMemberLabel');
    }
    async getGroupMembershipRequests(groupId) {
        const chat = await this.requireGroupChat(groupId, 'getGroupMembershipRequests');
        await this.refuseNonAdmin(chat, 'getGroupMembershipRequests', groupId);
        return (0, wwebjs_host_1.withPageWrite)(this.host, 'getGroupMembershipRequests', async () => {
            const raw = await this.client().getGroupMembershipRequests(groupId);
            return (raw ?? []).flatMap(entry => {
                const e = entry;
                const participantId = (0, whatsapp_web_js_types_1.readWid)(e.id);
                if (!participantId) {
                    return [];
                }
                const addedById = (0, whatsapp_web_js_types_1.readWid)(e.addedBy);
                const method = normalizeWwebjsRequestMethod(e.requestMethod);
                return [
                    {
                        participantId,
                        ...(addedById ? { addedById } : {}),
                        ...(method ? { method } : {}),
                        ...(typeof e.t === 'number' ? { requestedAt: e.t } : {}),
                    },
                ];
            });
        });
    }
    approveGroupMembershipRequests(groupId, participants) {
        return this.runMembershipRequestAction('approveGroupMembershipRequests', groupId, participants);
    }
    rejectGroupMembershipRequests(groupId, participants) {
        return this.runMembershipRequestAction('rejectGroupMembershipRequests', groupId, participants);
    }
    async runMembershipRequestAction(op, groupId, participants) {
        const chat = await this.requireGroupChat(groupId, op);
        if (!participants)
            await this.refuseNonAdmin(chat, op, groupId);
        const options = {
            requesterIds: participants?.map(wa_id_1.toParticipantWid) ?? null,
            sleep: [250, 500],
        };
        const raw = await (0, wwebjs_host_1.reportPageDeath)(this.host, op, () => this.client()[op](groupId, options));
        const results = (raw ?? []).map(entry => {
            const e = entry;
            return {
                id: (0, whatsapp_web_js_types_1.readWid)(e.requesterId ?? undefined) ?? '',
                success: e.error === undefined && e.message !== 'ServerStatusCodeError',
                ...(e.error !== undefined ? { status: e.error } : {}),
                ...(e.message ? { message: e.message } : {}),
            };
        });
        if (!participants) {
            return results;
        }
        return this.assertParticipantResults(op, groupId, results);
    }
}
exports.WwebjsGroups = WwebjsGroups;
//# sourceMappingURL=wwebjs-groups.js.map