"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.StoredChatPreviewService = void 0;
exports.ownAccountIds = ownAccountIds;
const common_1 = require("@nestjs/common");
const typeorm_1 = require("@nestjs/typeorm");
const typeorm_2 = require("typeorm");
const message_entity_1 = require("../../modules/message/entities/message.entity");
function ownAccountIds(phone) {
    return [`${phone}@c.us`, `${phone}@s.whatsapp.net`, phone];
}
let StoredChatPreviewService = class StoredChatPreviewService {
    repo;
    constructor(repo) {
        this.repo = repo;
    }
    async latestPerChat(sessionId, ownIds, limit) {
        if (!ownIds.length)
            return [];
        const driver = this.repo.manager.connection.driver;
        const isPostgres = this.repo.manager.connection.options.type === 'postgres';
        const lastStored = isPostgres ? 'w."id"' : 'w."rowid"';
        const nDirection = isPostgres ? 'n."direction"' : '+n."direction"';
        const table = this.repo.metadata.tablePath
            .split('.')
            .map(part => driver.escape(part))
            .join('.');
        const [sql, params] = driver.escapeQueryWithParameters(`SELECT m."chatId", m."waMessageId", m."direction", m."author", m."timestamp", m."body", m."type",
         (
           SELECT n."chatName" FROM ${table} n
           WHERE n."sessionId" = :sessionId AND n."chatId" = c."chatId" AND ${nDirection} = :incoming
             AND n."to" IN (:...ownIds) AND n."chatName" IS NOT NULL AND n."timestamp" IS NOT NULL
           ORDER BY n."timestamp" DESC
           LIMIT 1
         ) AS "name"
       FROM (
         SELECT l."chatId" FROM ${table} l
         WHERE l."sessionId" = :sessionId AND l."timestamp" IS NOT NULL
         GROUP BY l."chatId" ORDER BY MAX(l."timestamp") DESC${limit > 0 ? ` LIMIT ${Math.floor(limit)}` : ''}
       ) c
       JOIN ${table} m ON m."id" = (
         SELECT w."id" FROM ${table} w
         WHERE w."sessionId" = :sessionId AND w."chatId" = c."chatId"
           AND w."timestamp" IS NOT NULL AND w."waMessageId" IS NOT NULL
           AND (CASE WHEN w."direction" = :incoming THEN w."to" ELSE w."from" END) IN (:...ownIds)
         ORDER BY w."timestamp" DESC, w."createdAt" DESC, ${lastStored} DESC
         LIMIT 1
       )
       ORDER BY m."timestamp" DESC`, { sessionId, ownIds, incoming: message_entity_1.MessageDirection.INCOMING });
        const rows = await this.repo.manager.query(sql, params);
        return rows.map(row => ({
            chatId: row.chatId,
            id: row.waMessageId,
            fromMe: row.direction === message_entity_1.MessageDirection.OUTGOING,
            ...(row.author ? { author: row.author } : {}),
            timestamp: Number(row.timestamp),
            ...(row.body ? { body: row.body } : {}),
            type: row.type,
            ...(row.name ? { name: row.name } : {}),
        }));
    }
};
exports.StoredChatPreviewService = StoredChatPreviewService;
exports.StoredChatPreviewService = StoredChatPreviewService = __decorate([
    (0, common_1.Injectable)(),
    __param(0, (0, typeorm_1.InjectRepository)(message_entity_1.Message, 'data')),
    __metadata("design:paramtypes", [typeorm_2.Repository])
], StoredChatPreviewService);
//# sourceMappingURL=baileys-stored-chat-previews.service.js.map