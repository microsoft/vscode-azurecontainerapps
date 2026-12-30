/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { runWithTestActionContext } from '@microsoft/vscode-azext-utils';
import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { Uri, type WorkspaceFolder } from 'vscode';
import { browseItem } from '../src/constants';
import { getExternalPaths, isPathInside } from '../src/utils/pathUtils';
import { quickPickWithBrowse } from '../src/utils/workspaceUtils';

suite('external paths', () => {
    let testDir: string;
    let workspaceDir: string;
    let sharedDir: string;

    // workspace/src/
    // workspace/linked -> shared/
    // workspace-link -> workspace/
    // shared/
    suiteSetup(async () => {
        // The temp folder is itself a link on macOS
        testDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aca-test-')));
        workspaceDir = path.join(testDir, 'workspace');
        sharedDir = path.join(testDir, 'shared');

        await fs.mkdir(path.join(workspaceDir, 'src'), { recursive: true });
        await fs.mkdir(sharedDir);
        await fs.symlink(sharedDir, path.join(workspaceDir, 'linked'), 'junction');
        await fs.symlink(workspaceDir, path.join(testDir, 'workspace-link'), 'junction');
    });

    suiteTeardown(async () => {
        await fs.rm(testDir, { recursive: true, force: true });
    });

    test('isPathInside', () => {
        const isInside = (relativePath: string) => isPathInside(workspaceDir, path.join(workspaceDir, relativePath));

        assert.ok(isInside('.'));
        assert.ok(isInside('src'));
        assert.ok(isInside('..docker'));

        assert.ok(!isInside('..'));
        assert.ok(!isInside('../shared'));
        assert.ok(!isInside('../workspace-two'));
    });

    test('getExternalPaths', async () => {
        const getExternal = (folder: string, target: string) => getExternalPaths(path.join(testDir, folder), [path.join(testDir, target)]);

        assert.deepStrictEqual(await getExternal('workspace', 'workspace/src'), []);
        assert.deepStrictEqual(await getExternal('workspace-link', 'workspace-link/src'), []);
        assert.deepStrictEqual(await getExternal('workspace', 'missing'), []);

        assert.deepStrictEqual(await getExternal('workspace', 'shared'), [sharedDir]);
        assert.deepStrictEqual(await getExternal('workspace', 'workspace/linked'), [sharedDir]);
    });

    test('quickPickWithBrowse asks about listed folders that link outside, but not browsed ones', async () => {
        const rootFolder: WorkspaceFolder = { uri: Uri.file(workspaceDir), name: 'workspace', index: 0 };
        const picks = [
            { label: 'src', data: path.join(workspaceDir, 'src') },
            { label: 'linked', data: path.join(workspaceDir, 'linked') },
            browseItem,
        ];

        await runWithTestActionContext('quickPickWithBrowse', async context => {
            const pickFolder = () => quickPickWithBrowse(context, picks, {}, {}, rootFolder);

            // Fails when a prompt has no input and when an input isn't used
            await context.ui.runWithInputs(['src'], pickFolder);
            await context.ui.runWithInputs(['linked', 'Continue'], pickFolder);
            await context.ui.runWithInputs([browseItem.label, sharedDir], pickFolder);
        });
    });
});
