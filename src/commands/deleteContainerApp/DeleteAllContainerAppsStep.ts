/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.md in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { type ContainerAppsAPIClient } from "@azure/arm-appcontainers";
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

            progress.report({ message: deleting });

            if (context.skipMissingContainerApps) {
                try {
                    await webClient.containerApps.get(resourceGroup, containerAppName);
                } catch (error) {
                    if (!isNotFoundError(error)) {
                        throw error;
                    }

                    ext.outputChannel.appendLog(localize('containerAppNoLongerExists', 'Container app "{0}" no longer exists.', containerAppName));
                    continue;
                }
            }

            try {
                await webClient.containerApps.beginDeleteAndWait(resourceGroup, containerAppName);
            } catch (error) {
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
}
