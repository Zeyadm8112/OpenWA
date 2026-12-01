import { ValidationOptions } from 'class-validator';
export declare function collectFilterErrors(value: unknown, boundIds?: boolean): string[];
export declare function IsValidWebhookFilters(validationOptions?: ValidationOptions): (object: object, propertyName: string) => void;
