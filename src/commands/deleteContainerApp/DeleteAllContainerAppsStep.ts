/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.md in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { type ContainerApp, type ContainerAppsAPIClient } from "@azure/arm-appcontainers";
import { AzureWizardExecuteStep } from "@microsoft/vscode-azext-utils";
import { type Progress } from "vscode";
import { ext } from "../../extensionVariables";
import { createContainerAppsAPIClient } from "../../utils/azureClients";
import { isSuccessStatusError } from "../../utils/isSuccessStatusError";
import { localize } from "../../utils/localize";
import { isNotFoundError } from "../../utils/notFoundError";
import { type IDeleteContainerAppWizardContext } from "./IDeleteContainerAppWizardContext";

export class DeleteAllContainerAppsStep extends AzureWizardExecuteStep<IDeleteContainerAppWizardContext> {
    public priority: number = 100;

    public async execute(context: IDeleteContainerAppWizardContext, progress: Progress<{ message?: string | undefined; increment?: number | undefined }>): Promise<void> {
        const webClient: ContainerAppsAPIClient = await createContainerAppsAPIClient([context, context.subscription]);

        for (const { name: containerAppName, resourceGroup } of context.containerApps) {
            const deleting: string = localize('deletingContainerApp', 'Deleting container app "{0}"...', containerAppName);
            const deleted: string = localize('deletedContainerApp', 'Deleted container app "{0}".', containerAppName);
            const noLongerExists: string = localize('containerAppNoLongerExists', 'Container app "{0}" no longer exists.', containerAppName);

            progress.report({ message: deleting });

            if (context.managedEnvironmentId) {
                let containerApp: ContainerApp;
                try {
                    containerApp = await webClient.containerApps.get(resourceGroup, containerAppName);
                } catch (error) {
                    if (!isNotFoundError(error)) {
                        throw error;
                    }

                    ext.outputChannel.appendLog(noLongerExists);
                    continue;
                }

                if (!containerApp.managedEnvironmentId) {
                    throw new Error(localize('containerAppEnvironmentUnknown', 'Container app "{0}" was not deleted because its environment could not be verified.', containerAppName));
                }

                // The app may have been recreated in another environment since the apps were listed
                if (containerApp.managedEnvironmentId.toLowerCase() !== context.managedEnvironmentId.toLowerCase()) {
                    ext.outputChannel.appendLog(localize('containerAppInOtherEnvironment', 'Skipped container app "{0}" because it now belongs to another environment.', containerAppName));
                    continue;
                }
            }

            try {
                await webClient.containerApps.beginDeleteAndWait(resourceGroup, containerAppName);
            } catch (error) {
                // The error can come from another URL, e.g. while polling or after a redirect, so check the app itself
                if (context.managedEnvironmentId && isNotFoundError(error) && await this.isMissing(webClient, resourceGroup, containerAppName)) {
                    ext.outputChannel.appendLog(noLongerExists);
                    continue;
                }

                if (!isSuccessStatusError(error)) {
                    throw error;
                }
            }

            ext.outputChannel.appendLog(deleted);
        }
    }

    public shouldExecute(context: IDeleteContainerAppWizardContext): boolean {
        return !!context.containerApps?.length;
    }

    private async isMissing(client: ContainerAppsAPIClient, resourceGroup: string, containerAppName: string): Promise<boolean> {
        try {
            await client.containerApps.get(resourceGroup, containerAppName);
            return false;
        } catch (error) {
            return isNotFoundError(error);
        }
    }
}
