/*---------------------------------------------------------------------------------------------
*  Copyright (c) Microsoft Corporation. All rights reserved.
*  Licensed under the MIT License. See License.md in the project root for license information.
*--------------------------------------------------------------------------------------------*/

import { type DockerBuildRequest as AcrDockerBuildRequest } from "@azure/arm-containerregistry";
import { ActivityChildItem, ActivityChildType, AzureWizardExecuteStep, activityFailContext, activityFailIcon, activityProgressContext, activityProgressIcon, createContextValue, type ExecuteActivityOutput } from "@microsoft/vscode-azext-utils";
import retry from 'p-retry';
import * as path from 'path';
import { TreeItemCollapsibleState, type Progress } from "vscode";
import { ext } from "../../../../extensionVariables";
import { localize } from "../../../../utils/localize";
import { type BuildImageInAzureImageSourceContext } from "./BuildImageInAzureImageSourceContext";

const runStepContext: string = 'runStepItem';

// Todo: Run and build image step should probably be merged into one to simplify showing the activity outputs
export class RunStep<T extends BuildImageInAzureImageSourceContext> extends AzureWizardExecuteStep<T> {
    public priority: number = 540;

    public async execute(context: T, progress: Progress<{ message?: string | undefined; increment?: number | undefined }>): Promise<void> {
        const runRequest: AcrDockerBuildRequest = {
            type: 'DockerBuildRequest',
            imageNames: [context.imageName],
            isPushEnabled: true,
            sourceLocation: context.uploadedSourceLocation,
            platform: { os: context.os },
            dockerFilePath: path.relative(context.srcPath, context.dockerfilePath)
        };

        const retries = 3;
        await retry(
            async (currentAttempt: number): Promise<void> => {
                const message: string = currentAttempt === 1 ?
                    localize('buildingImage', 'Building image...') :
                    localize('buildingImageAttempt', 'Building image (Attempt {0}/{1})...', currentAttempt, retries + 1);
                progress.report({ message: message });
                ext.outputChannel.appendLog(message);

                context.run = await context.client.registries.beginScheduleRunAndWait(context.resourceGroupName, context.registryName, runRequest);

            },
            { retries, minTimeout: 2 * 1000 }
        );
    }

    public shouldExecute(context: T): boolean {
        return !context.run;
    }

    public createSuccessOutput(): ExecuteActivityOutput {
        // Skip here, success will be output by the build image step
        return {};
    }

    public createProgressOutput(context: T): ExecuteActivityOutput {
        return {
            item: new ActivityChildItem({
                label: localize('buildImageLabel', 'Build image "{0}" in registry "{1}"', context.imageName, context.registryName),
                contextValue: createContextValue([runStepContext, activityProgressContext]),
                activityType: ActivityChildType.Progress,
                iconPath: activityProgressIcon
            })
        };
    }

    public createFailOutput(context: T): ExecuteActivityOutput {
        return {
            item: new ActivityChildItem({
                label: localize('runLabel', 'Build image "{0}" in registry "{1}"', context.imageName, context.registryName),
                contextValue: createContextValue([runStepContext, activityFailContext]),
                initialCollapsibleState: TreeItemCollapsibleState.Expanded,
                activityType: ActivityChildType.Fail,
                iconPath: activityFailIcon,
                isParent: true,
            }),
            message: localize('runFail', 'Failed to build image "{0}" in registry "{1}".', context.imageName, context.registryName)
        };
    }
}
