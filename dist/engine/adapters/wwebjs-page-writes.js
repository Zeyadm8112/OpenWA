"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.runWriteInPage = runWriteInPage;
exports.pinInPage = pinInPage;
exports.isRetryableStatus = isRetryableStatus;
exports.settleWriteStatus = settleWriteStatus;
const engine_refused_error_1 = require("../../common/errors/engine-refused.error");
const engine_transport_error_1 = require("../../common/errors/engine-transport.error");
async function runWriteInPage(write) {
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
    const call = (mod, name) => typeof mod?.[name] === 'function' ? mod[name].bind(mod) : undefined;
    const createWid = call(find('WAWebWidFactory'), 'createWid');
    const getChat = call(w.WWebJS, 'getChat');
    const crop = call(w.WWebJS, 'cropAndResizeImage');
    let run;
    if (createWid) {
        switch (write.kind) {
            case 'subject': {
                const set = call(find('WAWebGroupModifyInfoJob'), 'setGroupSubject');
                if (set) {
                    run = async () => {
                        await set(createWid(write.chatId), write.subject);
                        return { status: 200 };
                    };
                }
                break;
            }
            case 'description': {
                const set = call(find('WAWebGroupModifyInfoJob'), 'setGroupDescription');
                const randomHex = call(find('WARandomHex'), 'randomHex');
                if (set && randomHex && getChat) {
                    run = async () => {
                        const chat = (await getChat(write.chatId, { getAsModel: false }));
                        await set({
                            desc: write.description === '' ? null : write.description,
                            groupWid: createWid(write.chatId),
                            newDescId: randomHex(8),
                            prevDescId: chat.groupMetadata.descId,
                        });
                        return { status: 200 };
                    };
                }
                break;
            }
            case 'picture': {
                const thumbs = find('WAWebCollections')?.ProfilePicThumb;
                const known = call(thumbs, 'get');
                const lookup = call(thumbs, 'find');
                const send = call(find('WAWebContactProfilePicThumbBridge'), 'sendSetPicture');
                if (known && lookup && send && crop) {
                    run = async () => {
                        const thumbnail = await crop(write.picture, { asDataUrl: true, mimetype: 'image/jpeg', size: 96 });
                        const profilePic = await crop(write.picture, { asDataUrl: true, mimetype: 'image/jpeg', size: 640 });
                        const entry = (known(write.chatId) || (await lookup(write.chatId)));
                        if (!entry?.canSet())
                            return { status: 403, local: true };
                        const res = (await send(createWid(write.chatId), thumbnail, profilePic));
                        return { status: typeof res?.status === 'number' ? res.status : 403 };
                    };
                }
                break;
            }
            case 'property': {
                const set = call(find('WAWebSetPropertyGroupAction'), 'setGroupProperty');
                if (set && getChat) {
                    run = async () => {
                        const chat = await getChat(write.chatId, { getAsModel: false });
                        const response = (await set(chat, write.property, write.value));
                        if (response?.name === 'SetPropertyResponseClientError') {
                            return { status: Number(response.value?.errorSetPropertyClientErrors?.value?.code) || 403 };
                        }
                        if (response?.name === 'SetPropertyResponseServerError') {
                            return { status: Number(response.value?.errorServerErrors?.value?.code) || 500 };
                        }
                        return { status: 200 };
                    };
                }
                break;
            }
        }
    }
    if (!run) {
        const helper = write.kind === 'picture' ? crop : write.kind === 'subject' ? w.WWebJS : getChat;
        return helper ? 'missing' : 'no-helpers';
    }
    try {
        return await run();
    }
    catch (err) {
        const failure = err;
        if (failure?.name === 'ActionError')
            return { status: 403, local: true };
        if (typeof failure?.name === 'string' && failure.name.endsWith('ServerStatusCodeError')) {
            return { status: typeof failure.status === 'number' ? failure.status : 403 };
        }
        throw err;
    }
}
async function pinInPage(messageId, pin, durationSeconds) {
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
    const call = (mod, name) => typeof mod?.[name] === 'function' ? mod[name].bind(mod) : undefined;
    const send = call(find('WAWebSendPinMessageAction'), 'sendPinInChatMsg');
    if (!send)
        return 'missing';
    if (send.length >= 3)
        return 'legacy';
    const types = find('WAWebProtobufsE2E.pb')?.Message$PinInChatMessage$Type;
    const pinType = types?.[pin ? 'PIN_FOR_ALL' : 'UNPIN_FOR_ALL'];
    const toOption = call(find('WAWebPinMsgConstants'), 'getPinExpiryOption');
    const messages = find('WAWebCollections')?.Msg;
    const getMessage = call(messages, 'get');
    const findMessages = call(messages, 'getMessagesById');
    if (send.length !== 1 || typeof pinType !== 'number' || (pin && !toOption) || !getMessage)
        return 'missing';
    const message = getMessage(messageId) ??
        (await findMessages?.([messageId]))?.messages?.[0];
    if (!message)
        return false;
    try {
        const sent = (await send({
            msg: message,
            pinType,
            pinExpiryDurationOption: pin ? toOption?.(durationSeconds) : undefined,
        }));
        return sent?.messageSendResult === 'OK';
    }
    catch (err) {
        const failure = err;
        if (typeof failure?.message === 'string' &&
            /PinInChat send Error|Unexpeded pin expiry duration/.test(failure.message)) {
            return false;
        }
        if (failure?.name === 'ContactBlocked')
            return { status: 403, local: true };
        if (typeof failure?.name === 'string' && failure.name.endsWith('ServerStatusCodeError')) {
            return { status: typeof failure.status === 'number' ? failure.status : 403 };
        }
        throw err;
    }
}
function isRetryableStatus(status) {
    return status === 408 || status === 423 || status === 429 || status >= 500;
}
function settleWriteStatus(status, outcome, local = false) {
    if (status >= 200 && status < 300)
        return;
    if (isRetryableStatus(status)) {
        throw new engine_transport_error_1.EngineTransportError(`WhatsApp answered ${status} to ${outcome.request} and ${outcome.nothing}. Retry after a pause.`);
    }
    throw new engine_refused_error_1.EngineRefusedError(outcome.refused(status, local));
}
//# sourceMappingURL=wwebjs-page-writes.js.map