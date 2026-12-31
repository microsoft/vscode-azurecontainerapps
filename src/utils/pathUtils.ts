/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { parseError } from '@microsoft/vscode-azext-utils';
import { realpath } from 'fs/promises';
import * as path from 'path';

/**
 * Returns true if `targetPath` is `parentPath` or is somewhere below it. Compares the paths as given, without resolving symlinks.
 */
export function isPathInside(parentPath: string, targetPath: string): boolean {
    const relativePath: string = path.relative(parentPath, targetPath);
    // The result is absolute when the paths are on different Windows drives
    return relativePath !== '..' && !relativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(relativePath);
}

/**
 * Resolves symlinks and returns the target paths that are outside of the folder. Skips paths that don't exist.
 */
export async function getExternalPaths(folderPath: string, targetPaths: string[]): Promise<string[]> {
    const resolvedFolderPath: string = await tryResolvePath(folderPath) ?? folderPath;
    const resolvedPaths: (string | undefined)[] = await Promise.all(targetPaths.map(targetPath => tryResolvePath(targetPath)));
    return resolvedPaths.filter((resolvedPath): resolvedPath is string => !!resolvedPath && !isPathInside(resolvedFolderPath, resolvedPath));
}

/**
 * Resolves symlinks. Returns undefined if the path doesn't exist.
 */
async function tryResolvePath(fsPath: string): Promise<string | undefined> {
    try {
        return await realpath(fsPath);
    } catch (error) {
        return ['ENOENT', 'ENOTDIR'].includes(parseError(error).errorType) ? undefined : fsPath;
    }
}
