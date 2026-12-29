/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'path';

/**
 * Returns true if `targetPath` is `parentPath` or is somewhere below it. Compares the paths as given, without resolving symlinks.
 */
export function isPathInside(parentPath: string, targetPath: string): boolean {
    const relativePath: string = path.relative(parentPath, targetPath);
    // The result is absolute when the paths are on different Windows drives
    return relativePath !== '..' && !relativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(relativePath);
}
