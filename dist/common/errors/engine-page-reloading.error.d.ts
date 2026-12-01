import { EngineNotReadyError } from './engine-not-ready.error';
export declare const PAGE_RELOADING_MESSAGE: string;
export declare const ENGINE_PAGE_RELOADING = "ENGINE_PAGE_RELOADING";
export declare const PAGE_RELOADING_RETRY_AFTER_SECONDS = 5;
export declare class EnginePageReloadingError extends EngineNotReadyError {
    constructor();
}
