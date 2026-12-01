import type { NextFunction, Request, Response } from 'express';
export declare function refuseUnrestorableImport(bodyLimitBytes: number, mayRestore: (req: Request) => boolean | Promise<boolean>): (req: Request, res: Response, next: NextFunction) => void;
export declare function refuseUnrestorableImportBody(req: Request, body: Buffer): void;
