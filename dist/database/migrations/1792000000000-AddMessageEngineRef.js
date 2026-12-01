"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AddMessageEngineRef1792000000000 = void 0;
class AddMessageEngineRef1792000000000 {
    name = 'AddMessageEngineRef1792000000000';
    async up(queryRunner) {
        if (!(await queryRunner.hasTable('messages')) || (await queryRunner.hasColumn('messages', 'engineRef')))
            return;
        await queryRunner.query(`ALTER TABLE "messages" ADD COLUMN "engineRef" text`);
    }
    async down(queryRunner) {
        if (!(await queryRunner.hasColumn('messages', 'engineRef')))
            return;
        await queryRunner.query(`ALTER TABLE "messages" DROP COLUMN "engineRef"`);
    }
}
exports.AddMessageEngineRef1792000000000 = AddMessageEngineRef1792000000000;
//# sourceMappingURL=1792000000000-AddMessageEngineRef.js.map