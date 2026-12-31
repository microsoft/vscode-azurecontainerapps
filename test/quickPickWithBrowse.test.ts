/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { runWithTestActionContext } from '@microsoft/vscode-azext-utils';
import * as assert from 'assert';
import { browseItem } from '../src/constants';
import { quickPickWithBrowse } from '../src/utils/workspaceUtils';

suite('quickPickWithBrowse', () => {
    test('returns the folder chosen with Browse', async () => {
        await runWithTestActionContext('quickPickWithBrowse', async context => {
            const folder = await context.ui.runWithInputs([browseItem.label, 'folder'], () => quickPickWithBrowse(context, [browseItem], {}, {}));
            assert.ok(folder?.endsWith('folder'));
        });
    });
});
