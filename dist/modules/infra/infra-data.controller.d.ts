import { StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { ImportDataDto } from './dto/import-data.dto';
import { InfraDataService, InfraImportDataResult } from './infra-data.service';
export declare class InfraDataController {
    private readonly infraData;
    private readonly logger;
    constructor(infraData: InfraDataService);
    exportData(includePluginSecrets?: string, res?: Response): Promise<StreamableFile>;
    importData(data: ImportDataDto): Promise<InfraImportDataResult>;
}
