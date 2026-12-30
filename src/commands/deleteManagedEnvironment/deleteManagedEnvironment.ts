/*---------------------------------------------------------------------------------------------
*  Copyright (c) Microsoft Corporation. All rights reserved.
*  Licensed under the MIT License. See License.txt in the project root for license information.
*--------------------------------------------------------------------------------------------*/

import { getResourceGroupFromId } from "@microsoft/vscode-azext-azureutils";
import { AzureWizard, createSubscriptionContext, type IActionContext } from "@microsoft/vscode-azext-utils";
import { ext } from "../../extensionVariables";
import { ContainerAppItem } from "../../tree/ContainerAppItem";
import { ManagedEnvironmentItem } from "../../tree/ManagedEnvironmentItem";
import { createActivityContext } from "../../utils/activityUtils";
import { localize } from "../../utils/localize";
import { throwIfNotFound } from "../../utils/notFoundError";
import { pickEnvironment } from "../../utils/pickItem/pickEnvironment";
import { DeleteAllContainerAppsStep } from "../deleteContainerApp/DeleteAllContainerAppsStep";
import { DeleteEnvironmentConfirmationStep } from "./DeleteEnvironmentConfirmationStep";
import { DeleteManagedEnvironmentStep } from "./DeleteManagedEnvironmentStep";
import { type IDeleteManagedEnvironmentContext } from "./IDeleteManagedEnvironmentContext";

export async function deleteManagedEnvironment(context: IActionContext, node?: ManagedEnvironmentItem): Promise<void> {
    const { subscription, managedEnvironment } = node ?? await pickEnvironment(context, {
        title: localize('deleteContainerAppsEnvironment', 'Delete Container Apps Environment'),
    });

    const containerApps = await ContainerAppItem.List(context, subscription, managedEnvironment.id);
    const resourceGroupName = getResourceGroupFromId(managedEnvironment.id);

    const wizardContext: IDeleteManagedEnvironmentContext = {
        ...context,
        ...await createActivityContext(),
        subscription: createSubscriptionContext(subscription),
        resourceGroupName: resourceGroupName,
        managedEnvironmentName: managedEnvironment.name,
        containerApps: containerApps.map(({ name, resourceGroup }) => ({ name, resourceGroup })),
        managedEnvironmentId: managedEnvironment.id,
    };

    const wizard = new AzureWizard<IDeleteManagedEnvironmentContext>(wizardContext, {
        title: localize('deleteManagedEnvironment', 'Delete container apps environment "{0}"', managedEnvironment.name),
        promptSteps: [new DeleteEnvironmentConfirmationStep()],
        executeSteps: [new DeleteAllContainerAppsStep(), new DeleteManagedEnvironmentStep()]
    });

    await wizard.prompt();

    try {
        await throwIfNotFound(
            () => ManagedEnvironmentItem.Get(context, subscription, resourceGroupName, managedEnvironment.name),
            localize('managedEnvNoLongerExists', 'Container apps environment "{0}" no longer exists.', managedEnvironment.name));
        await ext.state.showDeleting(managedEnvironment.id, async () => {
            await wizard.execute();
        });
    } finally {
        // Also refresh after a failure, otherwise the item keeps showing "Deleting..."
        ext.branchDataProvider.refresh();
    }
}
