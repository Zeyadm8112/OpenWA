import { NotFoundException, PipeTransform } from '@nestjs/common';
export declare const MAX_SESSION_ID_LENGTH = 128;
export declare class SessionIdPipe implements PipeTransform<string, string> {
    transform(value: string): string;
}
export declare function sessionNotFound(id: string): NotFoundException;
