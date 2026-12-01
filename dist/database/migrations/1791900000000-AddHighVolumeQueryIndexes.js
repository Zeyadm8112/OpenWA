"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AddHighVolumeQueryIndexes1791900000000 = void 0;
const TABLE_INDEXES = [
    {
        table: 'messages',
        indexes: [
            ['IDX_messages_sessionId_status', '"sessionId", "status"'],
            ['IDX_messages_sessionId_direction_createdAt', '"sessionId", "direction", "createdAt"'],
            ['IDX_messages_status_createdAt', '"status", "createdAt"'],
        ],
    },
    {
        table: 'webhook_delivery_failures',
        indexes: [
            ['IDX_webhook_delivery_failures_createdAt', '"createdAt"'],
            ['IDX_webhook_delivery_failures_sessionId_createdAt', '"sessionId", "createdAt"'],
        ],
    },
    {
        table: 'message_batches',
        indexes: [
            ['IDX_message_batches_status_created_at', '"status", "created_at"'],
            ['IDX_message_batches_session_id_status', '"session_id", "status"'],
        ],
    },
    {
        table: 'integration_delivery_failures',
        indexes: [
            ['IDX_integration_delivery_failures_createdAt', '"createdAt"'],
            ['IDX_integration_delivery_failures_sessionId', '"sessionId"'],
            ['IDX_integration_delivery_failures_redrive', '"pluginId", "instanceId", "redriven", "attempts", "createdAt"'],
        ],
    },
];
class AddHighVolumeQueryIndexes1791900000000 {
    name = 'AddHighVolumeQueryIndexes1791900000000';
    async up(queryRunner) {
        if (queryRunner.dataSource.options.type === 'postgres') {
            await queryRunner.query('SET LOCAL statement_timeout = 0');
        }
        for (const { table, indexes } of TABLE_INDEXES) {
            if (!(await queryRunner.hasTable(table)))
                continue;
            for (const [name, columns] of indexes) {
                await queryRunner.query(`CREATE INDEX IF NOT EXISTS "${name}" ON "${table}" (${columns})`);
            }
        }
    }
    async down(queryRunner) {
        for (const { indexes } of TABLE_INDEXES) {
            for (const [name] of indexes) {
                await queryRunner.query(`DROP INDEX IF EXISTS "${name}"`);
            }
        }
    }
}
exports.AddHighVolumeQueryIndexes1791900000000 = AddHighVolumeQueryIndexes1791900000000;
//# sourceMappingURL=1791900000000-AddHighVolumeQueryIndexes.js.map