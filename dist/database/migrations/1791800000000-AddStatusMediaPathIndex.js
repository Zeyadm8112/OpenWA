"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AddStatusMediaPathIndex1791800000000 = void 0;
class AddStatusMediaPathIndex1791800000000 {
    name = 'AddStatusMediaPathIndex1791800000000';
    async up(queryRunner) {
        if (queryRunner.dataSource.options.type === 'postgres') {
            await queryRunner.query('SET LOCAL statement_timeout = 0');
        }
        await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_status_updates_mediaPath" ON "status_updates" ("mediaPath") WHERE "mediaPath" IS NOT NULL`);
    }
    async down(queryRunner) {
        await queryRunner.query(`DROP INDEX IF EXISTS "IDX_status_updates_mediaPath"`);
    }
}
exports.AddStatusMediaPathIndex1791800000000 = AddStatusMediaPathIndex1791800000000;
//# sourceMappingURL=1791800000000-AddStatusMediaPathIndex.js.map