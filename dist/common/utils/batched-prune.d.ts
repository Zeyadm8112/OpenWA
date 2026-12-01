import type { FindOptionsOrder, FindOptionsWhere, Repository } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
export declare const PRUNE_BATCH_SIZE = 500;
export declare const PRUNE_READ_AHEAD_POSTGRES = 20;
export declare const PRUNE_PAUSE_MS_SQLITE = 5;
export interface PruneInBatchesOptions<T extends {
    id: string;
}> {
    repository: Repository<T>;
    where: FindOptionsWhere<T> | FindOptionsWhere<T>[];
    order?: FindOptionsOrder<T>;
    clear?: QueryDeepPartialEntity<T>;
    maxRows?: number;
    stopped?: () => boolean;
}
export declare function pruneInBatches<T extends {
    id: string;
}>(options: PruneInBatchesOptions<T>): Promise<number>;
