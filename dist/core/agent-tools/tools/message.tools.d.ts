import type { MessageService } from '../../../modules/message/message.service';
import { type SendIdempotencyService } from '../../../modules/message/idempotency/send-idempotency.service';
import { type AnyToolDescriptor } from '../tool-descriptor';
export declare function messageTools(message: MessageService, idempotency?: SendIdempotencyService): AnyToolDescriptor[];
