"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AddApiKeyDeniedPermissions1794000000000 = void 0;
class AddApiKeyDeniedPermissions1794000000000 {
    name = 'AddApiKeyDeniedPermissions1794000000000';
    async hasColumn(queryRunner, name) {
        if (queryRunner.connection.options.type === 'postgres') {
            const rows = (await queryRunner.query(`SELECT 1 FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = 'api_keys' AND column_name = '${name}'`));
            return rows.length > 0;
        }
        const rows = (await queryRunner.query(`PRAGMA table_info("api_keys")`));
        return rows.some(r => r.name === name);
    }
    async up(queryRunner) {
        if (!(await this.hasColumn(queryRunner, 'deniedPermissions'))) {
            await queryRunner.query(`ALTER TABLE "api_keys" ADD COLUMN "deniedPermissions" text NULL`);
        }
    }
    async down(queryRunner) {
        if (await this.hasColumn(queryRunner, 'deniedPermissions')) {
            await queryRunner.query(`ALTER TABLE "api_keys" DROP COLUMN "deniedPermissions"`);
        }
    }
}
exports.AddApiKeyDeniedPermissions1794000000000 = AddApiKeyDeniedPermissions1794000000000;
//# sourceMappingURL=1794000000000-AddApiKeyDeniedPermissions.js.map