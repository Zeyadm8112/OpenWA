"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AddIntegrationDeliveryFailureClaimedAt1792300000000 = void 0;
class AddIntegrationDeliveryFailureClaimedAt1792300000000 {
    name = 'AddIntegrationDeliveryFailureClaimedAt1792300000000';
    async up(queryRunner) {
        if (!(await queryRunner.hasTable('integration_delivery_failures')) ||
            (await queryRunner.hasColumn('integration_delivery_failures', 'claimedAt'))) {
            return;
        }
        const type = queryRunner.connection.options.type === 'postgres' ? 'timestamp' : 'text';
        await queryRunner.query(`ALTER TABLE "integration_delivery_failures" ADD COLUMN "claimedAt" ${type}`);
    }
    async down(queryRunner) {
        if (!(await queryRunner.hasColumn('integration_delivery_failures', 'claimedAt')))
            return;
        await queryRunner.query(`ALTER TABLE "integration_delivery_failures" DROP COLUMN "claimedAt"`);
    }
}
exports.AddIntegrationDeliveryFailureClaimedAt1792300000000 = AddIntegrationDeliveryFailureClaimedAt1792300000000;
//# sourceMappingURL=1792300000000-AddIntegrationDeliveryFailureClaimedAt.js.map