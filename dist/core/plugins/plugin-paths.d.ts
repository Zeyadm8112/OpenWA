import * as fs from 'fs';
export declare function lstatIfPresent(targetPath: string): fs.Stats | null;
export declare function assertPathContainedNoSymlinkEscape(baseDir: string, targetPath: string, errorFactory: (detail: string) => Error): void;
export declare function assertWritePathNoSymlinks(baseDir: string, relPath: string, errorFactory: (detail: string) => Error): void;
export declare function resolvePluginMainPath(pluginsDir: string, pluginId: string, main: string): string;
export declare function resolvePluginEntryPath(packageDir: string, entry: string): string;
export declare function pluginUpdateStagingDirName(pluginId: string): string;
export declare function pluginUpdateBackupDirName(pluginId: string): string;
