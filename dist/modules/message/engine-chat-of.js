"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.engineChatOf = engineChatOf;
const logger_service_1 = require("../../common/services/logger.service");
const logger = (0, logger_service_1.createLogger)('MessageEngineChat');
async function engineChatOf(messages, sessionId, chatId, messageId, thread) {
    try {
        const row = await messages.findOne({
            where: { sessionId, waMessageId: messageId },
            select: { chatId: true, engineRef: true },
        });
        if (!row?.engineRef?.addressed)
            return chatId;
        return row.chatId === chatId || (await thread(chatId)).includes(row.chatId) ? row.engineRef.chatId : chatId;
    }
    catch (error) {
        logger.warn(`Failed to read the chat message ${messageId} was delivered to`, { error: String(error) });
        return chatId;
    }
}
//# sourceMappingURL=engine-chat-of.js.map