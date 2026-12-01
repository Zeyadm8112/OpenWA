import { ConflictException } from '@nestjs/common';
export declare class EngineNotReadyError extends ConflictException {
    constructor(response?: string | Record<string, unknown>);
}
