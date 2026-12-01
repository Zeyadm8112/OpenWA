"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AddWebhookOutboxEngineRef1792100000000 = void 0;
class AddWebhookOutboxEngineRef1792100000000 {
    name = 'AddWebhookOutboxEngineRef1792100000000';
    async up(queryRunner) {
        if (!(await queryRunner.hasTable('webhook_outbox_events')) ||
            (await queryRunner.hasColumn('webhook_outbox_events', 'engineRef'))) {
            return;
        }
        await queryRunner.query(`ALTER TABLE "webhook_outbox_events" ADD COLUMN "engineRef" text`);
    }
    async down(queryRunner) {
        if (!(await queryRunner.hasColumn('webhook_outbox_events', 'engineRef')))
            return;
        await queryRunner.query(`ALTER TABLE "webhook_outbox_events" DROP COLUMN "engineRef"`);
    }
}
exports.AddWebhookOutboxEngineRef1792100000000 = AddWebhookOutboxEngineRef1792100000000;
//# sourceMappingURL=1792100000000-AddWebhookOutboxEngineRef.js.map