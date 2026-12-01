"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MessageMutationProjector = exports.unreadRowError = exports.ownRowVerdict = void 0;
const typeorm_1 = require("typeorm");
const message_entity_1 = require("../message/entities/message.entity");
const message_metadata_1 = require("../message/message-metadata");
const message_mutation_guard_1 = require("./message-mutation-guard");
const wa_id_1 = require("../../engine/identity/wa-id");
const message_row_judgement_1 = require("./message-row-judgement");
const isAbsent = (verdict) => !verdict.exists && !verdict.unread;
const ownRowVerdict = (own) => ({ exists: true, reason: null, rowId: own.rowId });
exports.ownRowVerdict = ownRowVerdict;
const unreadRowError = (verdict) => verdict.error ?? new Error('The stored row could not be read');
exports.unreadRowError = unreadRowError;
const unpairedLid = (author, postgres) => {
    const lid = postgres
        ? `split_part(replace(${author}, ':', '@'), '@', 1)`
        : `substr(${author}, 1, instr(replace(${author}, ':', '@'), '@') - 1)`;
    const reported = postgres ? '"paired"."isReported" = true' : '"paired"."isReported" = 1';
    const lids = (list) => postgres ? `SELECT jsonb_array_elements_text(CAST(${list} AS jsonb))` : `SELECT "value" FROM json_each(${list})`;
    const held = postgres
        ? 'jsonb_array_elements(CAST(:vetoHeld AS jsonb)) AS "held"("value")'
        : 'json_each(:vetoHeld) "held"';
    const heldAt = (at) => (postgres ? `("held"."value" ->> ${at})` : `json_extract("held"."value", '$[${at}]')`);
    return (`((${author} LIKE '%@lid' OR ${author} LIKE '%@hosted.lid') AND NOT EXISTS (SELECT 1 FROM "lid_mappings" "paired" ` +
        `WHERE "paired"."lid" = ${lid} AND "paired"."phone" IS NOT NULL AND ${reported} ` +
        `AND "paired"."lid" NOT IN (${lids(':vetoUnreported')}) AND "paired"."lid" NOT IN (${lids(':vetoRevoking')}) ` +
        `AND NOT EXISTS (SELECT 1 FROM ${held} WHERE ${heldAt(0)} = "paired"."lid" ` +
        `AND (${heldAt(1)} IS NULL OR ${heldAt(1)} <> "paired"."phone"))))`);
};
const addressedRefSql = (postgres) => postgres
    ? {
        addressed: `(CAST("engineRef" AS jsonb) ->> 'addressed') = 'true'`,
        chat: `(CAST("engineRef" AS jsonb) ->> 'chatId')`,
    }
    : { addressed: `json_extract("engineRef", '$.addressed') = 1`, chat: `json_extract("engineRef", '$.chatId')` };
async function claimedRow(sessionId, waMessageId, source, directory, postgres = false, lidRowVetoes) {
    const group = Boolean(source.chatId?.endsWith('@g.us'));
    const memberRevoke = source.kind === 'revoke' && group && source.fromMe === false && source.admin === false;
    const authorOnly = source.kind === 'edit' || (source.kind === 'revoke' && !group);
    const chats = new Set();
    for (const chat of [source.chatId, source.callerChatId]) {
        for (const id of chat ? await (0, message_mutation_guard_1.storedSpellings)(chat, directory) : [])
            chats.add(id);
    }
    const { addressed, chat } = addressedRefSql(postgres);
    const where = chats.size
        ? {
            sessionId,
            waMessageId,
            chatId: (0, typeorm_1.Raw)(alias => `((${alias} IN (:...claimedChats) AND ("engineRef" IS NULL OR ${addressed})) ` +
                `OR (${addressed} AND ${chat} IN (:...claimedChats)))`, { claimedChats: [...chats] }),
        }
        : { sessionId, waMessageId, engineRef: (0, typeorm_1.Raw)(alias => `(${alias} IS NULL OR ${addressed})`) };
    if ((authorOnly && source.fromMe !== undefined) || memberRevoke) {
        where.direction = source.fromMe ? message_entity_1.MessageDirection.OUTGOING : message_entity_1.MessageDirection.INCOMING;
    }
    if (source.author && (memberRevoke || (source.kind === 'edit' && group && source.fromMe === false))) {
        const authors = [(0, typeorm_1.IsNull)(), (0, typeorm_1.In)(await (0, message_mutation_guard_1.storedSpellings)(source.author, directory))];
        const named = (0, wa_id_1.parseWaId)(source.author);
        if (memberRevoke && named.kind === 'lid' && !(await directory?.resolveLid(named.userPart))) {
            authors.push(...['c.us', 's.whatsapp.net', 'hosted'].map(domain => (0, typeorm_1.Like)(`%@${domain}`)));
        }
        if (memberRevoke && named.kind === 'user') {
            const vetoes = lidRowVetoes?.() ?? { unreported: [], revoking: [], held: [] };
            authors.push((0, typeorm_1.Raw)(author => unpairedLid(author, postgres), {
                vetoUnreported: JSON.stringify(vetoes.unreported),
                vetoRevoking: JSON.stringify(vetoes.revoking),
                vetoHeld: JSON.stringify(vetoes.held),
            }));
        }
        where.author = (0, typeorm_1.Or)(...authors);
    }
    return where;
}
class MessageMutationProjector {
    messageRepository;
    eventsGateway;
    webhookService;
    messageMutations;
    logger;
    onMarkedEdited;
    resolveLid;
    onTextChanged;
    park;
    settled;
    lidsForPhone;
    lidRowVetoes;
    sendPending;
    constructor(messageRepository, eventsGateway, webhookService, messageMutations, logger, onMarkedEdited = () => undefined, resolveLid, onTextChanged = () => Promise.resolve(), park = (sessionId, waMessageId, _slots, error) => this.logger.error(`Failed to update message ${waMessageId} of session ${sessionId}`, String(error)), settled = () => undefined, lidsForPhone, lidRowVetoes, sendPending) {
        this.messageRepository = messageRepository;
        this.eventsGateway = eventsGateway;
        this.webhookService = webhookService;
        this.messageMutations = messageMutations;
        this.logger = logger;
        this.onMarkedEdited = onMarkedEdited;
        this.resolveLid = resolveLid;
        this.onTextChanged = onTextChanged;
        this.park = park;
        this.settled = settled;
        this.lidsForPhone = lidsForPhone;
        this.lidRowVetoes = lidRowVetoes;
        this.sendPending = sendPending;
    }
    applyReactionQueued(id, event, needsRow = false) {
        this.enqueueMessageMutation(id, event.messageId, () => this.applyReaction(id, event, needsRow));
    }
    applyMessageEditQueued(id, message, needsRow = false) {
        this.enqueueMessageMutation(id, message.messageId, () => this.applyMessageEdit(id, message, needsRow));
    }
    enqueueMessageMutation(id, messageId, work) {
        this.messageMutations.enqueue(`${id}:${messageId}`, work);
    }
    async foreignRowReason(sessionId, waMessageId, source) {
        return (await this.storedRowVerdict(sessionId, waMessageId, source)).reason;
    }
    async storedRowVerdict(sessionId, waMessageId, source) {
        if (!waMessageId)
            return { exists: false, reason: null };
        try {
            const row = await this.messageRepository.findOne({
                where: { sessionId, waMessageId },
                select: { id: true, chatId: true, direction: true, author: true, engineRef: true, from: true, to: true },
            });
            if (row) {
                return {
                    exists: true,
                    ...(await (0, message_row_judgement_1.judgeStoredRow)(row, waMessageId, source, this.resolveLid)),
                    row,
                    rowId: row.id,
                };
            }
            if (this.sendPending?.(sessionId, waMessageId)) {
                return {
                    exists: false,
                    reason: null,
                    unread: true,
                    error: new Error('The row of the send is not written yet'),
                };
            }
            return { exists: false, reason: null };
        }
        catch (error) {
            return { exists: false, reason: null, unread: true, error };
        }
    }
    async writeTarget(sessionId, waMessageId, source, verdict) {
        if (verdict.reason)
            return null;
        if (verdict.exists && verdict.rowId)
            return { id: verdict.rowId };
        if (verdict.unread || verdict.exists)
            return { sessionId, waMessageId };
        const resolveLid = this.resolveLid;
        return claimedRow(sessionId, waMessageId, source, resolveLid && {
            resolveLid: lid => resolveLid(`${lid}@lid`).catch(() => null),
            lidsForPhone: phone => this.lidsForPhone?.(phone).catch(() => []) ?? [],
        }, this.messageRepository.manager?.connection?.options?.type === 'postgres', this.lidRowVetoes);
    }
    async applyReaction(id, event, needsRow) {
        try {
            if (!event.messageId)
                return;
            const verdict = await this.storedRowVerdict(id, event.messageId, { kind: 'reaction', chatId: event.chatId });
            if (needsRow && !verdict.exists)
                return;
            if (verdict.reason) {
                this.logger.warn('Dropping a reaction aimed at a message of another chat', {
                    sessionId: id,
                    messageId: event.messageId,
                    reason: verdict.reason,
                });
                return;
            }
            const judge = { kind: 'reaction', chatId: event.chatId };
            const kept = { reactions: new Map([[event.senderId, { value: event.reaction ?? '', judge }]]) };
            let metadata = null;
            try {
                metadata = await this.writeReactions(id, event.messageId, { [event.senderId]: event.reaction ?? '' }, judge, verdict);
                await this.settled(id, event.messageId, kept);
            }
            catch (err) {
                await this.park(id, event.messageId, kept, err);
            }
            const reactions = metadata?.reactions;
            const payload = reactions ? { ...event, reactions } : { ...event };
            this.eventsGateway.emitMessageReaction(id, payload);
            void this.webhookService.dispatch(id, 'message.reaction', payload);
        }
        catch (err) {
            this.logger.error(`Failed to update message reaction: ${event.messageId}`, String(err));
        }
    }
    async applyMessageEdit(id, message, needsRow) {
        const source = { kind: 'edit', chatId: message.chatId, fromMe: message.fromMe, author: message.author };
        const verdict = await this.storedRowVerdict(id, message.messageId, source);
        if (needsRow && !verdict.exists)
            return;
        if (verdict.reason) {
            this.logger.warn('Dropping an edit aimed at a message of another chat or sender', {
                sessionId: id,
                messageId: message.messageId,
                reason: verdict.reason,
            });
            return;
        }
        let revoked = false;
        const slot = { body: message.body, judge: source, mark: 'changed', announceText: true };
        try {
            const { changed, target } = await this.writeEdit(id, message.messageId, slot, true, verdict);
            if (!changed && target) {
                revoked =
                    (await this.messageRepository.findOne({ where: { ...target, type: 'revoked' }, select: { id: true } })) !==
                        null;
            }
            await this.settled(id, message.messageId, { edit: slot });
        }
        catch (err) {
            await this.park(id, message.messageId, { edit: slot }, err);
        }
        if (revoked)
            return;
        const editedPayload = message;
        this.eventsGateway.emitMessageEdited(id, editedPayload);
        void this.webhookService.dispatch(id, 'message.edited', editedPayload);
    }
    async writeEdit(sessionId, waMessageId, slot, announce, verdict) {
        verdict ??= slot.own
            ? (0, exports.ownRowVerdict)(slot.own)
            : slot.judge
                ? await this.storedRowVerdict(sessionId, waMessageId, slot.judge)
                : undefined;
        if (verdict?.reason)
            return { changed: false };
        if (verdict?.unread) {
            if (slot.body !== undefined && slot.judge && !slot.outboxSettled) {
                await this.changeCopies(sessionId, waMessageId, slot.body, slot.judge);
                slot.outboxSettled = true;
            }
            throw (0, exports.unreadRowError)(verdict);
        }
        const target = verdict && (slot.judge || slot.own)
            ? (await this.writeTarget(sessionId, waMessageId, slot.judge, verdict))
            : { sessionId, waMessageId };
        if (slot.body !== undefined && !slot.textChanged) {
            const result = await this.messageRepository.update({ ...target, type: (0, typeorm_1.Not)('revoked'), body: (0, typeorm_1.Or)((0, typeorm_1.Not)(slot.body), (0, typeorm_1.IsNull)()) }, { body: slot.body });
            slot.textChanged = Boolean(result?.affected);
        }
        const changed = slot.textChanged === true;
        if (slot.mark === 'always' || (slot.mark === 'changed' && changed)) {
            await this.markMessageEdited(sessionId, waMessageId, target);
        }
        if (slot.body !== undefined && (changed || (verdict && isAbsent(verdict)))) {
            await this.changeCopies(sessionId, waMessageId, slot.body, slot.judge, verdict);
            slot.outboxSettled = true;
        }
        if (changed && announce && slot.announceText)
            await this.onTextChanged(sessionId, waMessageId);
        return { changed, target };
    }
    async writeReactions(sessionId, waMessageId, changes, judge, verdict) {
        verdict ??= await this.storedRowVerdict(sessionId, waMessageId, judge);
        return this.writeJudgedReactions(sessionId, waMessageId, changes, judge, verdict);
    }
    async writeJudgedReactions(sessionId, waMessageId, changes, judge, verdict) {
        if (verdict.reason)
            return null;
        if (verdict.unread)
            throw (0, exports.unreadRowError)(verdict);
        return (0, message_metadata_1.updateMessageMetadata)(this.messageRepository, (await this.writeTarget(sessionId, waMessageId, judge, verdict)), current => {
            const reactions = { ...current.reactions };
            for (const [sender, reaction] of Object.entries(changes)) {
                if (reaction)
                    reactions[sender] = reaction;
                else
                    delete reactions[sender];
            }
            return { ...current, reactions };
        });
    }
    async changeCopies(sessionId, waMessageId, body, source, verdict) {
        const filed = verdict?.moved && verdict.row ? (0, message_row_judgement_1.revokeSourceFor)(verdict.row) : undefined;
        const ours = Boolean(verdict?.exists && !verdict.reason);
        const predicate = source ? (0, message_row_judgement_1.outboxPayloadPredicate)(source, this.resolveLid, ours, filed) : undefined;
        await this.webhookService.changeMessageCopies?.(sessionId, waMessageId, { kind: 'rewrite', body }, predicate);
    }
    async markMessageEdited(sessionId, waMessageId, target = { sessionId, waMessageId }) {
        const marked = await (0, message_metadata_1.updateMessageMetadata)(this.messageRepository, target, metadata => ({
            ...metadata,
            edited: true,
        }));
        if (marked)
            this.onMarkedEdited(sessionId, waMessageId);
    }
    async recordOutboundMessageEdit(sessionId, messageId, body, source) {
        await new Promise(resolve => {
            this.enqueueMessageMutation(sessionId, messageId, async () => {
                try {
                    const verdict = source && (await this.storedRowVerdict(sessionId, messageId, source));
                    if (verdict?.reason) {
                        this.logger.warn('Not storing an edit aimed at a message of another chat or sender', {
                            sessionId,
                            messageId,
                            reason: verdict.reason,
                        });
                        return;
                    }
                    const slot = { body, judge: source, mark: 'always', announceText: true };
                    try {
                        await this.writeEdit(sessionId, messageId, slot, true, verdict);
                        await this.settled(sessionId, messageId, { edit: slot });
                    }
                    catch (err) {
                        await this.park(sessionId, messageId, { edit: slot }, err);
                    }
                }
                catch (err) {
                    this.logger.warn(`Failed to update stored body of edited message ${messageId}`, { error: String(err) });
                }
                finally {
                    resolve();
                }
            });
        });
    }
}
exports.MessageMutationProjector = MessageMutationProjector;
//# sourceMappingURL=message-mutation-projector.js.map