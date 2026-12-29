/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AzureWizard, UserCancelledError, type IAzureUserInput } from '@microsoft/vscode-azext-utils';
import * as assert from 'assert';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { Uri } from 'vscode';
import { DeploymentConfigurationListStep } from '../src/commands/deployWorkspaceProject/deploymentConfiguration/workspace/DeploymentConfigurationListStep';
import { type WorkspaceDeploymentConfigurationContext } from '../src/commands/deployWorkspaceProject/deploymentConfiguration/workspace/WorkspaceDeploymentConfigurationContext';
import { type DeploymentConfigurationSettings } from '../src/commands/deployWorkspaceProject/settings/DeployWorkspaceProjectSettingsV2';

suite('ConfirmExternalPathsStep', () => {
    let testDir: string;
    let workspaceDir: string;

    setup(async () => {
        // The temp folder is itself a symlink on macOS
        testDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aca-test-')));
        workspaceDir = path.join(testDir, 'workspace');
        for (const dir of [path.join(workspaceDir, 'src'), path.join(testDir, 'shared')]) {
            await fs.mkdir(dir, { recursive: true });
            await fs.writeFile(path.join(dir, 'Dockerfile'), 'FROM node:22\n');
            await fs.writeFile(path.join(dir, '.env'), 'KEY=value\n');
        }
        await fs.symlink(path.join(testDir, 'shared'), path.join(workspaceDir, 'linked'), 'junction');
        await fs.symlink(workspaceDir, path.join(testDir, 'workspace-link'), 'junction');
    });

    teardown(async () => {
        await fs.rm(testDir, { recursive: true, force: true });
    });

    /** Prompts with a saved configuration and returns the confirmation messages that were shown */
    async function getMessages(settings: DeploymentConfigurationSettings, options: { rootPath?: string; context?: Partial<WorkspaceDeploymentConfigurationContext>; cancel?: boolean } = {}): Promise<string[]> {
        const messages: string[] = [];
        const context = {
            telemetry: { properties: {}, measurements: {} },
            errorHandling: { issueProperties: {} },
            valuesToMask: [],
            ui: {
                onDidFinishPrompt: () => ({ dispose: () => undefined }),
                showWarningMessage: async (message: string, _options: unknown, item: unknown) => {
                    messages.push(message);
                    if (options.cancel) {
                        throw new UserCancelledError();
                    }
                    return item;
                },
            } as unknown as IAzureUserInput,
            rootFolder: { uri: Uri.file(options.rootPath ?? workspaceDir), name: 'workspace', index: 0 },
            deploymentConfigurationSettings: { label: 'saved', ...settings },
            ...options.context,
        } as unknown as WorkspaceDeploymentConfigurationContext;

        const wizard = new AzureWizard(context, { promptSteps: [new DeploymentConfigurationListStep()] });
        if (options.cancel) {
            await assert.rejects(wizard.prompt(), UserCancelledError);
        } else {
            await wizard.prompt();
        }
        return messages;
    }

    test('does not prompt for paths in the workspace folder', async () => {
        const settings = { srcPath: 'src', dockerfilePath: 'src/Dockerfile', envPath: 'src/.env' };
        assert.deepStrictEqual(await getMessages(settings), []);
        assert.deepStrictEqual(await getMessages(settings, { rootPath: path.join(testDir, 'workspace-link') }), []);
        assert.deepStrictEqual(await getMessages({ srcPath: '.', envPath: '' }), []);
    });

    for (const dir of ['../shared', 'linked']) {
        test(`lists the full paths when a configuration uses ${dir}`, async () => {
            const messages = await getMessages({ srcPath: dir, dockerfilePath: `${dir}/Dockerfile`, envPath: `${dir}/.env` });
            assert.strictEqual(messages.length, 1);
            const sharedDir: string = path.join(testDir, 'shared');
            const lines: string[] = messages[0].split('\n');
            for (const expectedPath of [sharedDir, path.join(sharedDir, 'Dockerfile'), path.join(sharedDir, '.env')]) {
                assert.ok(lines.includes(expectedPath), `${expectedPath} is missing from: ${messages[0]}`);
            }
        });
    }

    test('stops when the confirmation is canceled', async () => {
        assert.strictEqual((await getMessages({ srcPath: '../shared' }, { cancel: true })).length, 1);
    });

    test('does not prompt for missing files or saved paths that are not used', async () => {
        assert.deepStrictEqual(await getMessages({ srcPath: '../missing', dockerfilePath: 'src/Dockerfile/missing' }), []);
        assert.deepStrictEqual(await getMessages({ srcPath: '../shared' }, { context: { srcPath: workspaceDir } }), []);
    });
});
