"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AddMessageEchoOf1792200000000 = void 0;
class AddMessageEchoOf1792200000000 {
    name = 'AddMessageEchoOf1792200000000';
    async up(queryRunner) {
        if (!(await queryRunner.hasTable('messages')))
            return;
        if (queryRunner.dataSource.options.type === 'postgres') {
            await queryRunner.query('SET LOCAL statement_timeout = 0');
        }
        if (!(await queryRunner.hasColumn('messages', 'echoOf'))) {
            await queryRunner.query(`ALTER TABLE "messages" ADD COLUMN "echoOf" varchar`);
        }
        await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_messages_echoOf" ON "messages" ("echoOf") WHERE "echoOf" IS NOT NULL`);
    }
    async down(queryRunner) {
        await queryRunner.query(`DROP INDEX IF EXISTS "IDX_messages_echoOf"`);
        if (!(await queryRunner.hasColumn('messages', 'echoOf')))
            return;
        await queryRunner.query(`ALTER TABLE "messages" DROP COLUMN "echoOf"`);
    }
}
exports.AddMessageEchoOf1792200000000 = AddMessageEchoOf1792200000000;
//# sourceMappingURL=1792200000000-AddMessageEchoOf.js.map