import { ArgumentMetadata, INestApplication, PipeTransform, ValidationPipe, ValidationPipeOptions } from '@nestjs/common';
export declare const GLOBAL_VALIDATION_OPTIONS: ValidationPipeOptions;
export declare class NulBodyPipe implements PipeTransform {
    transform(value: unknown, { type, metatype }: ArgumentMetadata): unknown;
}
export declare class BodyWidthPipe implements PipeTransform {
    transform(value: unknown, { type, metatype }: ArgumentMetadata): unknown;
}
export declare class GlobalValidationPipe extends ValidationPipe {
    transform(value: unknown, metadata: ArgumentMetadata): Promise<unknown>;
}
export declare function applyGlobalValidation(app: INestApplication): void;
