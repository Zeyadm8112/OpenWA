export declare class PhoneWrites {
    private readonly tails;
    private readonly issued;
    run<T>(id: string, write: () => Promise<T>): Promise<T>;
    forget(id: string): void;
    hasPending(id: string): boolean;
    mark(id: string): number;
    overlapped(id: string, mark: number): boolean;
    readSettled<T>(id: string, read: () => Promise<T>): Promise<T>;
}
