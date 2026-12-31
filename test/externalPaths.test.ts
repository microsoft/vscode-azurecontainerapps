/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { Uri } from 'vscode';
import { ConfirmExternalPathsStep } from '../src/commands/deployWorkspaceProject/deploymentConfiguration/workspace/filePaths/ConfirmExternalPathsStep';
import { type WorkspaceDeploymentConfigurationContext } from '../src/commands/deployWorkspaceProject/deploymentConfiguration/workspace/WorkspaceDeploymentConfigurationContext';
import { type DeploymentConfigurationSettings } from '../src/commands/deployWorkspaceProject/settings/DeployWorkspaceProjectSettingsV2';
import { getExternalPaths, isPathInside } from '../src/utils/pathUtils';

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

    test('ConfirmExternalPathsStep', async () => {
        const shouldPrompt = async (deploymentConfigurationSettings: DeploymentConfigurationSettings) => {
            const step = new ConfirmExternalPathsStep();
            await step.configureBeforePrompt({ rootFolder: { uri: Uri.file(workspaceDir) }, deploymentConfigurationSettings } as WorkspaceDeploymentConfigurationContext);
            return step.shouldPrompt();
        };

        assert.ok(!await shouldPrompt({ srcPath: 'src', dockerfilePath: 'src', envPath: 'src' }));

        assert.ok(await shouldPrompt({ srcPath: '../shared' }));
        assert.ok(await shouldPrompt({ dockerfilePath: '../shared' }));
        assert.ok(await shouldPrompt({ envPath: '../shared' }));
    });
});
