/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.md in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { type EnvironmentVar } from '@azure/arm-appcontainers';
import { AzExtFsExtra, AzureWizard, AzureWizardPromptStep, callWithTelemetryAndErrorHandling, TestInput, TestUserInput } from '@microsoft/vscode-azext-utils';
import * as assert from 'assert';
import { tmpdir } from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { type DeployWorkspaceProjectInternalContext } from '../src/commands/deployWorkspaceProject/internal/DeployWorkspaceProjectInternalContext';
import { getStartingConfiguration } from '../src/commands/deployWorkspaceProject/internal/getStartingConfiguration/getStartingConfiguration';
import { EnvFileListStep, SetEnvironmentVariableOption } from '../src/commands/image/imageSource/EnvFileListStep';
import { ext } from '../src/extensionVariables';
import { ContainerAppItem, type ContainerAppModel } from '../src/tree/ContainerAppItem';
import { getWorkspaceFolderUri } from './testUtils';

suite('EnvFileListStep', () => {
    const existingVars: EnvironmentVar[] = [{ name: 'FOO', value: 'bar' }, { name: 'SECRET_REF', secretRef: 'mysecret' }];
    const skippedMessage = 'Skipped environment variable configuration for the container app because no .env files were detected.';
    const keptMessage = 'Existing environment variables will be kept for the updated container.';

    let originalAppendLog: typeof ext.outputChannel.appendLog;
    let logs: string[];
    let tempFolder: string;

    suiteSetup(async () => {
        tempFolder = path.join(tmpdir(), `envFileListStep-${Date.now()}`);
        await AzExtFsExtra.ensureDir(tempFolder);
        await AzExtFsExtra.writeFile(path.join(tempFolder, 'values.env'), 'NEW=value');
        await AzExtFsExtra.writeFile(path.join(tempFolder, 'empty.env'), '');
    });

    suiteTeardown(async () => {
        await AzExtFsExtra.deleteResource(tempFolder, { recursive: true });
    });

    setup(() => {
        logs = [];
        originalAppendLog = ext.outputChannel.appendLog;
        ext.outputChannel.appendLog = message => { logs.push(message); };
    });

    teardown(() => {
        ext.outputChannel.appendLog = originalAppendLog;
    });

    function createContainerApp(name: string, env?: EnvironmentVar[], containers = [{ name, env }]): ContainerAppModel {
        return ContainerAppItem.CreateContainerAppModel({
            id: `/subscriptions/subscription/resourceGroups/group/providers/Microsoft.App/containerApps/${name}`,
            name,
            location: 'eastus',
            managedEnvironmentId: '/subscriptions/subscription/resourceGroups/group/providers/Microsoft.App/managedEnvironments/environment',
            template: { containers },
        });
    }

    /** Runs the prompts with the starting configuration of a workspace project that has no .env file */
    async function runWizard(
        values: Partial<DeployWorkspaceProjectInternalContext>,
        inputs: (string | RegExp | TestInput)[] = [],
        options: { apps?: ContainerAppModel[], hasEnvFile?: boolean } = {},
    ): Promise<DeployWorkspaceProjectInternalContext> {
        let result: DeployWorkspaceProjectInternalContext | undefined;
        await callWithTelemetryAndErrorHandling('envFileListStep.test', async actionContext => {
            actionContext.errorHandling.rethrow = true;
            actionContext.errorHandling.suppressDisplay = true;

            const uri = getWorkspaceFolderUri('basic-js');
            const context = {
                ...actionContext,
                ui: new TestUserInput(vscode),
                rootFolder: vscode.workspace.getWorkspaceFolder(uri),
                activityChildren: [],
                ...values,
            } as unknown as DeployWorkspaceProjectInternalContext;

            // Only resolve the values under test so that no Azure resources are requested
            const { environmentVariables } = await getStartingConfiguration({ ...context, containerApp: undefined }, {});
            context.environmentVariables = options.hasEnvFile ? undefined : environmentVariables;

            const promptSteps: AzureWizardPromptStep<DeployWorkspaceProjectInternalContext>[] = [new EnvFileListStep()];
            if (options.apps) {
                promptSteps.unshift(new PickAppStep(options.apps));
                promptSteps.push(new ConfirmStep());
            }

            const wizard = new AzureWizard(context, { promptSteps });
            await (context.ui as TestUserInput).runWithInputs(inputs, () => wizard.prompt());
            result = context;
        });
        assert.ok(result);
        return result;
    }

    test('keeps plain and secretRef variables without prompting when there is no .env file', async () => {
        const context = await runWizard({ containerApp: createContainerApp('app', existingVars) });
        assert.deepStrictEqual(context.environmentVariables, existingVars);
        assert.strictEqual(context.envPath, undefined);
        assert.strictEqual(context.telemetry.properties.setEnvironmentVariableOption, SetEnvironmentVariableOption.UseExisting);
        assert.deepStrictEqual(logs, [keptMessage]);
    });

    test('keeps variables of an app selected during the wizard', async () => {
        const context = await runWizard({}, ['app-a', 'Continue'], { apps: [createContainerApp('app-a', existingVars)] });
        assert.deepStrictEqual(context.environmentVariables, existingVars);
        assert.deepStrictEqual(logs, [keptMessage]);
    });

    test('does not carry variables over when going back to select another app', async () => {
        const otherVars: EnvironmentVar[] = [{ name: 'OTHER', value: 'app' }];
        for (const [env, expected] of [[otherVars, otherVars], [undefined, []]]) {
            const apps = [createContainerApp('app-a', existingVars), createContainerApp('app-b', env)];
            const context = await runWizard({}, ['app-a', TestInput.BackButton, 'app-b', 'Continue'], { apps });
            assert.strictEqual(context.containerApp?.name, 'app-b');
            assert.deepStrictEqual(context.environmentVariables, expected);
        }
    });

    test('supports new apps and apps without variables or containers when there is no .env file', async () => {
        for (const containerApp of [undefined, createContainerApp('app'), createContainerApp('app', undefined, [])]) {
            logs = [];
            const context = await runWizard({ containerApp });
            assert.deepStrictEqual(context.environmentVariables, []);
            assert.strictEqual(context.telemetry.properties.setEnvironmentVariableOption, SetEnvironmentVariableOption.NoDotEnv);
            assert.deepStrictEqual(logs, [skippedMessage]);
        }
    });

    test('keeps variables when the user skips selecting a .env file', async () => {
        const context = await runWizard({ containerApp: createContainerApp('app', existingVars) }, ['Use existing configuration'], { hasEnvFile: true });
        assert.deepStrictEqual(context.environmentVariables, existingVars);
        assert.deepStrictEqual(logs, [keptMessage]);
    });

    test('replaces variables with an explicitly selected .env file, even when it is empty', async () => {
        for (const [fileName, expected] of [['values.env', [{ name: 'NEW', value: 'value' }]], ['empty.env', []]] as const) {
            logs = [];
            const envPath = path.join(tempFolder, fileName);
            const context = await runWizard({ containerApp: createContainerApp('app', existingVars), envPath });
            assert.deepStrictEqual(context.environmentVariables, expected);
            assert.deepStrictEqual(logs, [`Existing environment variables will be replaced using provided .env file "${envPath}".`]);
        }
    });

    test('does not report a replacement when there are no variables to replace', async () => {
        const envPath = path.join(tempFolder, 'values.env');
        await runWizard({ envPath });
        assert.deepStrictEqual(logs, [`Saved environment variables using provided .env file "${envPath}".`]);
    });

    test('does not report the live app variables as kept or replaced when editing a draft', async () => {
        const envPath = path.join(tempFolder, 'values.env');
        const values = { containerApp: createContainerApp('app', existingVars), isDraftCommand: true };
        await runWizard({ ...values, envPath });
        await runWizard(values, ['Use existing configuration'], { hasEnvFile: true });
        assert.deepStrictEqual(logs, [
            `Saved environment variables using provided .env file "${envPath}".`,
            'Used existing environment variable configuration.',
        ]);
    });
});

class PickAppStep extends AzureWizardPromptStep<DeployWorkspaceProjectInternalContext> {
    constructor(private readonly apps: ContainerAppModel[]) {
        super();
    }

    public async prompt(context: DeployWorkspaceProjectInternalContext): Promise<void> {
        const picks = this.apps.map(app => ({ label: app.name, data: app }));
        context.containerApp = (await context.ui.showQuickPick(picks, {})).data;
    }

    public shouldPrompt(context: DeployWorkspaceProjectInternalContext): boolean {
        return !context.containerApp;
    }
}

class ConfirmStep extends AzureWizardPromptStep<DeployWorkspaceProjectInternalContext> {
    public async prompt(context: DeployWorkspaceProjectInternalContext): Promise<void> {
        await context.ui.showQuickPick([{ label: 'Continue' }], {});
    }

    public shouldPrompt(): boolean {
        return true;
    }
}
