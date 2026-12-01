import { Group, GroupInfo, GroupJoinInfo, GroupMemberAddMode, GroupMembershipRequest, GroupMembershipRequestMethod, MediaInput, ParticipantOperationResult } from '../interfaces/whatsapp-engine.interface';
import { GroupMetadataRaw } from '../types/whatsapp-web-js.types';
import { type WwebjsEngineHost } from './wwebjs-host';
export declare function extractLinkedParentJID(groupMetadata?: GroupMetadataRaw): string | null;
export declare function revokeInviteInPage(chatId: string): Promise<{
    status: number;
    code?: string;
} | 'missing'>;
export declare function readInviteCodeInPage(chatId: string): Promise<{
    status: number;
    code?: string;
} | 'missing'>;
export declare function joinInviteInPage(inviteCode: string): Promise<{
    gid?: string;
    requested?: true;
    status?: number;
} | 'missing'>;
export declare function readInviteInfoInPage(inviteCode: string): Promise<{
    status: number;
    info?: unknown;
} | 'missing'>;
export declare function readInviteSenderInPage(): boolean;
export declare function deleteGroupPictureInPage(chatId: string): Promise<number | 'missing'>;
export declare function normalizeWwebjsMemberAddMode(raw: string | boolean | undefined): GroupMemberAddMode | undefined;
export declare function normalizeWwebjsRequestMethod(raw: string | undefined): GroupMembershipRequestMethod | undefined;
export type ReadSelfLidResult = {
    ok: true;
    lid: string | null;
} | {
    ok: false;
};
export declare function readSelfLidInPage(): ReadSelfLidResult;
export declare class WwebjsGroups {
    private readonly host;
    private readonly selfLidCache;
    constructor(host: WwebjsEngineHost);
    private client;
    private resolveSelfIds;
    getGroups(): Promise<Group[]>;
    getGroupInfo(groupId: string): Promise<GroupInfo | null>;
    createGroup(_name: string, _participants: string[]): Promise<Group>;
    addParticipants(groupId: string, participants: string[]): Promise<ParticipantOperationResult[]>;
    removeParticipants(groupId: string, participants: string[]): Promise<ParticipantOperationResult[]>;
    promoteParticipants(groupId: string, participants: string[]): Promise<ParticipantOperationResult[]>;
    demoteParticipants(groupId: string, participants: string[]): Promise<ParticipantOperationResult[]>;
    private runStatusOnlyParticipantOp;
    private runParticipantBatch;
    private assertParticipantResults;
    leaveGroup(groupId: string): Promise<void>;
    private page;
    private write;
    setGroupSubject(groupId: string, subject: string): Promise<void>;
    setGroupDescription(groupId: string, description: string): Promise<void>;
    getGroupInviteCode(groupId: string): Promise<string>;
    revokeGroupInviteCode(groupId: string): Promise<string>;
    getGroupJoinInfo(inviteCode: string): Promise<GroupJoinInfo>;
    joinGroupViaInviteCode(inviteCode: string): Promise<string>;
    private requireGroupChat;
    private refuseNonAdmin;
    setGroupMessagesAdminsOnly(groupId: string, adminsOnly: boolean): Promise<void>;
    setGroupPicture(groupId: string, media: MediaInput): Promise<void>;
    deleteGroupPicture(groupId: string): Promise<void>;
    setGroupMemberAddMode(groupId: string, mode: GroupMemberAddMode): Promise<void>;
    setGroupInfoAdminsOnly(groupId: string, adminsOnly: boolean): Promise<void>;
    setGroupEphemeral(_groupId: string, _durationSec: number): Promise<void>;
    setGroupMemberLabel(_groupId: string, _label: string): Promise<void>;
    getGroupMembershipRequests(groupId: string): Promise<GroupMembershipRequest[]>;
    approveGroupMembershipRequests(groupId: string, participants?: string[]): Promise<ParticipantOperationResult[]>;
    rejectGroupMembershipRequests(groupId: string, participants?: string[]): Promise<ParticipantOperationResult[]>;
    private runMembershipRequestAction;
}
