/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AzureWizardPromptStep, nonNullProp } from '@microsoft/vscode-azext-utils';
import * as path from 'path';
import { getExternalPaths } from '../../../../../utils/pathUtils';
import { confirmExternalPaths } from '../../../../../utils/workspaceUtils';
import { type WorkspaceDeploymentConfigurationContext } from '../WorkspaceDeploymentConfigurationContext';
import { useRemoteConfigurationKey } from './EnvUseRemoteConfigurationPromptStep';

/**
 * Asks before using a saved configuration whose paths resolve outside of the workspace folder.
 */
export class ConfirmExternalPathsStep<T extends WorkspaceDeploymentConfigurationContext> extends AzureWizardPromptStep<T> {
    private externalPaths: string[] = [];

    public async configureBeforePrompt(context: T): Promise<void> {
        const rootPath: string = nonNullProp(context, 'rootFolder').uri.fsPath;
        this.externalPaths = await getExternalPaths(rootPath, this.getConfigPaths(context).map(configPath => path.join(rootPath, configPath)));
    }

    public async prompt(context: T): Promise<void> {
        await confirmExternalPaths(context, nonNullProp(context, 'rootFolder'), this.externalPaths);
    }

    public shouldPrompt(): boolean {
        return this.externalPaths.length > 0;
    }

    /**
     * Returns the saved paths that later steps will use.
     */
    private getConfigPaths(context: T): string[] {
        const settings = context.deploymentConfigurationSettings;
        return [
            context.srcPath ? undefined : settings?.srcPath,
            context.dockerfilePath ? undefined : settings?.dockerfilePath,
            settings?.envPath === useRemoteConfigurationKey ? undefined : settings?.envPath,
        ].filter((configPath): configPath is string => !!configPath);
    }
}
