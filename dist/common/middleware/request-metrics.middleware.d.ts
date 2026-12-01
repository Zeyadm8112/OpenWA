import { Request, Response, NextFunction } from 'express';
export declare const HTTP_REQUEST_METRICS_CLAIMED: unique symbol;
export declare function claimHttpRequestMetrics(req: Request): void;
export declare function markDroppedResponse(res: Response, status: number): void;
export declare function unfinishedResponseStatus(res: Response): number;
export declare function requestMetricsBoundaryMiddleware(req: Request, res: Response, next: NextFunction): void;
