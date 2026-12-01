import type { GroupService } from '../../../modules/group/group.service';
import type { SessionService } from '../../../modules/session/session.service';
import { type AnyToolDescriptor } from '../tool-descriptor';
export declare function groupTools(group: GroupService, session: Pick<SessionService, 'findOne'>): AnyToolDescriptor[];
