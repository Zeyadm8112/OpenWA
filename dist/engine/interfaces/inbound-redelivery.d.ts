export interface InboundRedelivery {
    redeliverInbound(raw: string): Promise<boolean>;
    restoreStoredCopy(raw: string, revoked: boolean, keptAt: number): Promise<boolean>;
    restoreStoredChange(raw: string): Promise<boolean>;
}
export declare const handsBackInbound: (engine: unknown) => engine is InboundRedelivery;
