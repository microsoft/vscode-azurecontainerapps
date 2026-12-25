/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { type ExecuteActivityContext, type IActionContext, type ISubscriptionContext } from "@microsoft/vscode-azext-utils";

export interface IDeleteContainerAppWizardContext extends IActionContext, ExecuteActivityContext {
    subscription: ISubscriptionContext;
    // An app can be in a different resource group than its environment, so each app needs its own
    containerApps: { name: string; resourceGroup: string }[];
    // Set when the apps are deleted with their environment. Apps that are gone or now belong to another environment are skipped.
    managedEnvironmentId?: string;
}
