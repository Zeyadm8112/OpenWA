import { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { SendIdempotencyService } from './send-idempotency.service';
export { sendFailureProvesNothingSent } from './run-idempotent-send';
export declare const IDEMPOTENCY_KEY_HEADER = "idempotency-key";
export declare const IDEMPOTENT_REPLAYED_HEADER = "idempotent-replayed";
export declare class SendIdempotencyInterceptor implements NestInterceptor {
    private readonly store;
    constructor(store: SendIdempotencyService);
    intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>>;
}
