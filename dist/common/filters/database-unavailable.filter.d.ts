import { ArgumentsHost } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
export declare const DATABASE_UNAVAILABLE_MESSAGE = "The database could not serve the request; retry later. A write may already have taken effect: check before repeating it.";
export declare function markAfterEffect<T>(error: T): T;
export declare class DatabaseUnavailableFilter extends BaseExceptionFilter {
    private readonly logger;
    catch(exception: unknown, host: ArgumentsHost): void;
}
