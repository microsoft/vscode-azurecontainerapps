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
import { type IDeleteContainerAppWizardContext } from "./IDeleteContainerAppWizardContext";

export class DeleteAllContainerAppsStep extends AzureWizardExecuteStep<IDeleteContainerAppWizardContext> {
    public priority: number = 100;

    public async execute(context: IDeleteContainerAppWizardContext, progress: Progress<{ message?: string | undefined; increment?: number | undefined }>): Promise<void> {
        const containerAppNames: string[] = Array.isArray(context.containerAppNames) ? context.containerAppNames : [context.containerAppNames];
        const webClient: ContainerAppsAPIClient = await createContainerAppsAPIClient([context, context.subscription]);

        for (const containerAppName of containerAppNames) {
            const deleting: string = localize('deletingContainerApp', 'Deleting container app "{0}"...', containerAppName);
            const deleted: string = localize('deletedContainerApp', 'Deleted container app "{0}".', containerAppName);

            progress.report({ message: deleting });

            try {
                await webClient.containerApps.beginDeleteAndWait(context.resourceGroupName, containerAppName);
            } catch (error) {
                if (!isSuccessStatusError(error)) {
                    throw error;
                }
            }

            ext.outputChannel.appendLog(deleted);
        }
    }

    public shouldExecute(context: IDeleteContainerAppWizardContext): boolean {
        return !!context.containerAppNames?.length;
    }
}
