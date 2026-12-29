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
import { deployWorkspaceProjectApiInternal } from '../src/commands/api/deployWorkspaceProjectApi';
import { ConfirmExternalPathsStep } from '../src/commands/deployWorkspaceProject/deploymentConfiguration/workspace/filePaths/ConfirmExternalPathsStep';
import { type WorkspaceDeploymentConfigurationContext } from '../src/commands/deployWorkspaceProject/deploymentConfiguration/workspace/WorkspaceDeploymentConfigurationContext';
import { browseItem } from '../src/constants';
import { getExternalPaths, isPathInside } from '../src/utils/pathUtils';
import { quickPickWithBrowse, selectWorkspaceFile } from '../src/utils/workspaceUtils';

suite('external paths', () => {
    let testDir: string;
    let workspaceDir: string;
    let sharedDir: string;

    // workspace/src/
    // workspace/linked -> shared/
    // workspace-link -> workspace/
    // shared/Dockerfile
    suiteSetup(async () => {
        // The temp folder is itself a link on macOS
        testDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aca-test-')));
        workspaceDir = path.join(testDir, 'workspace');
        sharedDir = path.join(testDir, 'shared');

        await fs.mkdir(path.join(workspaceDir, 'src'), { recursive: true });
        await fs.mkdir(sharedDir);
        await fs.writeFile(path.join(sharedDir, 'Dockerfile'), 'FROM node:22\n');
        await fs.symlink(sharedDir, path.join(workspaceDir, 'linked'), 'junction');
        await fs.symlink(workspaceDir, path.join(testDir, 'workspace-link'), 'junction');
    });

    suiteTeardown(async () => {
        await fs.rm(testDir, { recursive: true, force: true });
    });

    test('isPathInside', () => {
        const isInside = (relativePath: string) => isPathInside(workspaceDir, path.join(workspaceDir, relativePath));

        assert.ok(isInside('.'));
        assert.ok(isInside('src/Dockerfile'));
        assert.ok(isInside('..docker/Dockerfile'));

        assert.ok(!isInside('..'));
        assert.ok(!isInside('../Dockerfile'));
        assert.ok(!isInside('../workspace-two/Dockerfile'));
    });

    suite('getExternalPaths', () => {
        test('skips paths inside the folder', async () => {
            assert.deepStrictEqual(await getExternalPaths(workspaceDir, [workspaceDir, path.join(workspaceDir, 'src')]), []);
        });

        test('skips paths inside a folder opened through a link', async () => {
            const linkedWorkspaceDir: string = path.join(testDir, 'workspace-link');
            assert.deepStrictEqual(await getExternalPaths(linkedWorkspaceDir, [path.join(linkedWorkspaceDir, 'src')]), []);
        });

        test('skips missing paths', async () => {
            assert.deepStrictEqual(await getExternalPaths(workspaceDir, [path.join(testDir, 'missing')]), []);
        });

        test('returns paths outside the folder', async () => {
            assert.deepStrictEqual(await getExternalPaths(workspaceDir, [path.join(workspaceDir, 'src'), sharedDir]), [sharedDir]);
        });

        test('returns the real location of links that lead outside the folder', async () => {
            const linkedPaths: string[] = [path.join(workspaceDir, 'linked'), path.join(workspaceDir, 'linked', 'Dockerfile')];
            assert.deepStrictEqual(await getExternalPaths(workspaceDir, linkedPaths), [sharedDir, path.join(sharedDir, 'Dockerfile')]);
        });
    });

    // runWithInputs fails when a prompt has no input and when an input isn't used
    suite('confirmation', () => {
        let rootFolder: WorkspaceFolder;

        suiteSetup(() => {
            rootFolder = { uri: Uri.file(workspaceDir), name: 'workspace', index: 0 };
        });

        test('asks about a listed folder that links outside', async () => {
            await runWithTestActionContext('quickPickWithBrowse', async context => {
                const picks = ['src', 'linked'].map(name => ({ label: name, data: path.join(workspaceDir, name) }));
                const pickFolder = () => quickPickWithBrowse(context, picks, {}, {}, rootFolder);

                await context.ui.runWithInputs(['src'], pickFolder);
                await context.ui.runWithInputs(['linked', 'Continue'], pickFolder);
            });
        });

        test('asks about an auto-selected file that links outside', async () => {
            await runWithTestActionContext('selectWorkspaceFile', async context => {
                await context.ui.runWithInputs(['Continue'], () =>
                    selectWorkspaceFile({ ...context, rootFolder }, '', { autoSelectIfOne: true }, '**/Dockerfile'));
            });
        });

        test('opens the dialog for Browse and does not ask about the chosen folder', async () => {
            await runWithTestActionContext('quickPickWithBrowse', async context => {
                const srcPath = await context.ui.runWithInputs([browseItem.label, sharedDir], () =>
                    quickPickWithBrowse(context, [browseItem], {}, {}, rootFolder));
                assert.strictEqual(srcPath, Uri.file(sharedDir).fsPath);
            });
        });

        test('asks about saved paths that are outside', async () => {
            const asksAbout = async (context: Partial<WorkspaceDeploymentConfigurationContext>) => {
                const step = new ConfirmExternalPathsStep();
                await step.configureBeforePrompt({ rootFolder, ...context } as WorkspaceDeploymentConfigurationContext);
                return step.shouldPrompt();
            };

            for (const setting of ['srcPath', 'dockerfilePath', 'envPath']) {
                assert.ok(!await asksAbout({ deploymentConfigurationSettings: { [setting]: 'src' } }), setting);
                assert.ok(await asksAbout({ deploymentConfigurationSettings: { [setting]: '../shared' } }), setting);
            }

            // The saved path isn't used when the context already has one
            assert.ok(!await asksAbout({ deploymentConfigurationSettings: { srcPath: '../shared' }, srcPath: workspaceDir }));
        });

        test('asks about paths passed to the deploy API', async () => {
            await runWithTestActionContext('deployWorkspaceProjectApi', async context => {
                // No inputs are set, so the first prompt fails with its own message
                await assert.rejects(deployWorkspaceProjectApiInternal(context, { srcPath: testDir }), /outside the workspace folder/);
            });
        });
    });
});
