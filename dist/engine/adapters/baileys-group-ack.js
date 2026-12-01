"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.GroupAckAggregator = exports.GROUP_ACK_MAX_HELD = exports.GROUP_ACK_RETRY_MS = exports.GROUP_ACK_FOLLOW_MS = exports.GROUP_ACK_MAX_KEYS = exports.GROUP_ACK_MAX_MESSAGES = void 0;
const wa_id_1 = require("../identity/wa-id");
exports.GROUP_ACK_MAX_MESSAGES = 500;
exports.GROUP_ACK_MAX_KEYS = 300_000;
exports.GROUP_ACK_FOLLOW_MS = 7 * 24 * 60 * 60 * 1000;
exports.GROUP_ACK_RETRY_MS = 30_000;
exports.GROUP_ACK_MAX_HELD = 5_000;
const MAX_UNREADABLE_GROUPS = 256;
const MAX_ROSTER_RETRIES = 4;
function weightOf(entry) {
    return entry.state === 'following' ? entry.members.size + 2 * entry.size : 1;
}
function entryKey(chatId, messageId) {
    return `${chatId}|${messageId}`;
}
function identityKey(jid) {
    const { kind, userPart: user } = (0, wa_id_1.parseWaId)(jid);
    return kind === 'user' || kind === 'lid' ? `${kind}:${user}` : undefined;
}
class GroupAckAggregator {
    host;
    now;
    maxMessages;
    maxKeys;
    maxHeld;
    entries = new Map();
    loading = new Map();
    reading = new Map();
    unreadable = new Map();
    outdated = new WeakSet();
    held = new Map();
    heldCount = 0;
    weight = 0;
    constructor(host, now = () => performance.now(), maxMessages = exports.GROUP_ACK_MAX_MESSAGES, maxKeys = exports.GROUP_ACK_MAX_KEYS, maxHeld = exports.GROUP_ACK_MAX_HELD) {
        this.host = host;
        this.now = now;
        this.maxMessages = maxMessages;
        this.maxKeys = maxKeys;
        this.maxHeld = maxHeld;
    }
    async record(event) {
        if ((0, wa_id_1.chatKind)(event.chatId) !== 'group')
            return;
        const key = entryKey(event.chatId, event.messageId);
        const followed = await this.follow(key, event);
        if (followed === 'unreadable') {
            this.hold(key, event);
            return;
        }
        const waiting = this.release(key);
        if (followed === 'finished')
            return;
        for (const receipt of waiting)
            this.count(key, followed, receipt);
        this.count(key, followed, event);
    }
    membershipChanged(groupId) {
        const current = this.reading.get(groupId);
        if (!current)
            return;
        this.outdated.add(current);
        this.reading.delete(groupId);
    }
    forget(chatId, participants) {
        for (const [key, entry] of [...this.entries]) {
            if (entry.state !== 'following' || entry.chatId !== chatId || this.entries.get(key) !== entry)
                continue;
            const gone = new Set();
            for (const jid of participants) {
                const member = this.memberOf(entry, jid);
                if (member !== undefined)
                    gone.add(member);
            }
            if (gone.size === 0)
                continue;
            const before = weightOf(entry);
            for (const [identity, member] of entry.members) {
                if (gone.has(member))
                    entry.members.delete(identity);
            }
            for (const member of gone) {
                entry.delivered.delete(member);
                entry.read.delete(member);
            }
            entry.size -= gone.size;
            this.weight += weightOf(entry) - before;
            if (entry.size === 0)
                this.remember(key, { state: 'finished', heardAt: this.now() });
            else
                this.settle(key, entry);
        }
    }
    count(key, following, event) {
        if (following.reported === 2)
            return;
        const member = this.memberOf(following, event.participant);
        if (member === undefined)
            return;
        following.delivered.add(member);
        if (event.status !== 'delivered')
            following.read.add(member);
        this.settle(key, following);
    }
    settle(key, following) {
        const reached = following.read.size === following.size ? 2 : following.delivered.size === following.size ? 1 : 0;
        while (following.reported < reached) {
            following.reported = following.reported === 0 ? 1 : 2;
            this.report(following.messageId, following.reported === 1 ? 'delivered' : 'read', following.chatId);
        }
        if (following.reported === 2)
            this.remember(key, { state: 'finished', heardAt: this.now() });
    }
    report(messageId, status, chatId) {
        try {
            this.host.report(messageId, status, chatId);
        }
        catch (error) {
            this.host.warn('Reporting the aggregate ack of a group message failed', {
                messageId,
                status,
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }
    follow(key, event) {
        const now = this.now();
        const known = this.entries.get(key);
        if (known && now - known.heardAt < exports.GROUP_ACK_FOLLOW_MS) {
            known.heardAt = now;
            this.entries.delete(key);
            this.entries.set(key, known);
            return Promise.resolve(known.state === 'finished' ? 'finished' : known);
        }
        const joined = this.loading.get(key);
        if (joined)
            return joined;
        const retryAt = this.unreadable.get(event.chatId);
        if (retryAt !== undefined) {
            if (now < retryAt)
                return Promise.resolve('unreadable');
            this.unreadable.delete(event.chatId);
        }
        const pending = this.load(key, event, now).finally(() => this.loading.delete(key));
        this.loading.set(key, pending);
        return pending;
    }
    async load(key, event, now) {
        const roster = await this.readCurrentRoster(event.chatId);
        if (!roster)
            return 'unreadable';
        const members = new Map();
        let size = 0;
        for (const forms of roster) {
            const keys = forms.map(identityKey).filter((identity) => identity !== undefined);
            if (keys.length === 0)
                continue;
            const number = keys.map(identity => members.get(identity)).find(known => known !== undefined) ?? size++;
            for (const identity of keys)
                members.set(identity, number);
        }
        if (size === 0) {
            this.remember(key, { state: 'finished', heardAt: now });
            return 'finished';
        }
        const following = {
            state: 'following',
            messageId: event.messageId,
            chatId: event.chatId,
            members,
            size,
            delivered: new Set(),
            read: new Set(),
            reported: 0,
            heardAt: now,
        };
        this.remember(key, following);
        return following;
    }
    async readCurrentRoster(chatId) {
        let roster = null;
        for (let attempt = 0; attempt <= MAX_ROSTER_RETRIES; attempt++) {
            const read = this.readRoster(chatId);
            roster = await read;
            if (!roster || !this.outdated.has(read))
                break;
        }
        return roster;
    }
    readRoster(chatId) {
        const joined = this.reading.get(chatId);
        if (joined)
            return joined;
        const pending = (async () => {
            try {
                return await this.host.readRoster(chatId);
            }
            catch (error) {
                this.host.warn('Reading a group roster to follow the acks of its messages failed', {
                    chatId,
                    error: error instanceof Error ? error.message : String(error),
                });
                return null;
            }
        })()
            .then(roster => {
            if (!roster && this.reading.get(chatId) === pending)
                this.markUnreadable(chatId);
            return roster;
        })
            .finally(() => {
            if (this.reading.get(chatId) === pending)
                this.reading.delete(chatId);
        });
        this.reading.set(chatId, pending);
        return pending;
    }
    markUnreadable(chatId) {
        this.unreadable.delete(chatId);
        this.unreadable.set(chatId, this.now() + exports.GROUP_ACK_RETRY_MS);
        if (this.unreadable.size > MAX_UNREADABLE_GROUPS) {
            const oldest = this.unreadable.keys().next().value;
            if (oldest !== undefined)
                this.unreadable.delete(oldest);
        }
    }
    hold(key, event) {
        const waiting = this.held.get(key);
        if (waiting)
            waiting.push(event);
        else
            this.held.set(key, [event]);
        this.heldCount++;
        while (this.heldCount > this.maxHeld) {
            const oldest = this.held.keys().next().value;
            if (oldest === undefined)
                break;
            this.release(oldest);
        }
    }
    release(key) {
        const waiting = this.held.get(key);
        if (!waiting)
            return [];
        this.held.delete(key);
        this.heldCount -= waiting.length;
        return waiting;
    }
    memberOf(following, participant) {
        const identity = identityKey(participant);
        if (!identity)
            return undefined;
        const direct = following.members.get(identity);
        if (direct !== undefined || (0, wa_id_1.parseWaId)(participant).kind !== 'lid')
            return direct;
        const phone = this.host.resolvePhone?.(participant);
        return phone ? following.members.get(`user:${(0, wa_id_1.userPart)(phone)}`) : undefined;
    }
    remember(key, entry) {
        this.drop(key);
        this.entries.set(key, entry);
        this.weight += weightOf(entry);
        const now = this.now();
        for (const [id, oldest] of this.entries) {
            if (id === key)
                break;
            const withinLimits = this.entries.size <= this.maxMessages && this.weight <= this.maxKeys;
            if (withinLimits && now - oldest.heardAt < exports.GROUP_ACK_FOLLOW_MS)
                break;
            this.drop(id);
        }
    }
    drop(key) {
        const entry = this.entries.get(key);
        if (!entry)
            return;
        this.weight -= weightOf(entry);
        this.entries.delete(key);
    }
}
exports.GroupAckAggregator = GroupAckAggregator;
//# sourceMappingURL=baileys-group-ack.js.map