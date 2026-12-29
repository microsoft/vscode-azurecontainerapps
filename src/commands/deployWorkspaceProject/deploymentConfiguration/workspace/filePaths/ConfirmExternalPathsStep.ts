/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AzureWizardPromptStep, nonNullProp, parseError } from '@microsoft/vscode-azext-utils';
import { realpath } from 'fs/promises';
import * as path from 'path';
import { localize } from '../../../../../utils/localize';
import { isPathInside } from '../../../../../utils/pathUtils';
import { type WorkspaceDeploymentConfigurationContext } from '../WorkspaceDeploymentConfigurationContext';
import { useRemoteConfigurationKey } from './EnvUseRemoteConfigurationPromptStep';

/**
 * Asks before using a saved configuration whose paths resolve outside of the workspace folder.
 */
export class ConfirmExternalPathsStep<T extends WorkspaceDeploymentConfigurationContext> extends AzureWizardPromptStep<T> {
    private externalPaths: string[] = [];

    public async configureBeforePrompt(context: T): Promise<void> {
        const rootPath: string = nonNullProp(context, 'rootFolder').uri.fsPath;
        const resolvedRootPath: string = await tryResolvePath(rootPath) ?? rootPath;

        const externalPaths = new Set<string>();
        for (const configPath of this.getConfigPaths(context)) {
            const resolvedPath: string | undefined = await tryResolvePath(path.join(rootPath, configPath));
            if (resolvedPath && !isPathInside(resolvedRootPath, resolvedPath)) {
                externalPaths.add(resolvedPath);
            }
        }
        this.externalPaths = [...externalPaths];
    }

    public async prompt(context: T): Promise<void> {
        await context.ui.showWarningMessage(
            localize('confirmExternalPaths', 'This deployment configuration uses paths outside of the workspace folder "{0}":\n\n{1}\n\nDo you want to continue?', nonNullProp(context, 'rootFolder').name, this.externalPaths.join('\n')),
            { modal: true, stepName: 'confirmExternalPaths' },
            { title: localize('continue', 'Continue') },
        );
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

/**
 * Resolves symlinks. Returns undefined if the path doesn't exist, since the verify steps report missing files.
 */
async function tryResolvePath(fsPath: string): Promise<string | undefined> {
    try {
        return await realpath(fsPath);
    } catch (error) {
        return ['ENOENT', 'ENOTDIR'].includes(parseError(error).errorType) ? undefined : fsPath;
    }
}
