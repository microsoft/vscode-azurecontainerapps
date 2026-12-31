/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AzureWizardPromptStep, nonNullProp } from '@microsoft/vscode-azext-utils';
import * as path from 'path';
import { localize } from '../../../../../utils/localize';
import { getExternalPaths } from '../../../../../utils/pathUtils';
import { type WorkspaceDeploymentConfigurationContext } from '../WorkspaceDeploymentConfigurationContext';

/**
 * Asks before using a saved configuration whose paths resolve outside of the workspace folder.
 */
export class ConfirmExternalPathsStep<T extends WorkspaceDeploymentConfigurationContext> extends AzureWizardPromptStep<T> {
    private externalPaths: string[] = [];

    public async configureBeforePrompt(context: T): Promise<void> {
        const rootPath: string = nonNullProp(context, 'rootFolder').uri.fsPath;
        const { srcPath, dockerfilePath, envPath } = nonNullProp(context, 'deploymentConfigurationSettings');
        const savedPaths: string[] = [srcPath, dockerfilePath, envPath].filter((savedPath): savedPath is string => !!savedPath);
        this.externalPaths = await getExternalPaths(rootPath, savedPaths.map(savedPath => path.join(rootPath, savedPath)));
    }

    public async prompt(context: T): Promise<void> {
        await context.ui.showWarningMessage(
            localize('confirmExternalPaths', 'This will use files outside the workspace folder "{0}". Do you want to continue?', nonNullProp(context, 'rootFolder').name),
            { modal: true, detail: this.externalPaths.join('\n\n'), stepName: 'confirmExternalPaths' },
            { title: localize('continue', 'Continue') },
        );
    }

    public shouldPrompt(): boolean {
        return this.externalPaths.length > 0;
    }
}
