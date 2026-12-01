import { MigrationInterface, QueryRunner } from 'typeorm';
export declare class AddApiKeyDeniedPermissions1794000000000 implements MigrationInterface {
    name: string;
    private hasColumn;
    up(queryRunner: QueryRunner): Promise<void>;
    down(queryRunner: QueryRunner): Promise<void>;
}
