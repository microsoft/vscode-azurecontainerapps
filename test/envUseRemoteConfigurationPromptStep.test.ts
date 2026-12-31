/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { EnvUseRemoteConfigurationPromptStep } from '../src/commands/deployWorkspaceProject/deploymentConfiguration/workspace/filePaths/EnvUseRemoteConfigurationPromptStep';
import { type WorkspaceDeploymentConfigurationContext } from '../src/commands/deployWorkspaceProject/deploymentConfiguration/workspace/WorkspaceDeploymentConfigurationContext';
import { getWorkspaceFolderUri } from './testUtils';

suite('EnvUseRemoteConfigurationPromptStep', () => {
    // app1/.env.example has MESSAGE='container apps (app1)'
    async function shouldPrompt(appValue: string): Promise<boolean> {
        const step = new EnvUseRemoteConfigurationPromptStep();
        await step.configureBeforePrompt({
            rootFolder: { uri: getWorkspaceFolderUri('monorepo-admincreds') },
            deploymentConfigurationSettings: { envPath: 'app1/.env.example' },
            resourceGroup: {},
            // The SDK returns unset properties as undefined
            containerApp: { template: { containers: [{ env: [{ name: 'MESSAGE', value: appValue, secretRef: undefined }] }] } },
        } as WorkspaceDeploymentConfigurationContext);
        return step.shouldPrompt();
    }

    test('only asks when the env file and the app differ', async () => {
        assert.strictEqual(await shouldPrompt('container apps (app1)'), false);
        assert.strictEqual(await shouldPrompt('changed'), true);
    });
});
