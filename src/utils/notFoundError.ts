/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.md in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isRestError, type RestError } from "@azure/core-rest-pipeline";

const notFoundCodes: string[] = ['ResourceNotFound', 'ResourceGroupNotFound', 'ContainerAppNotFound', 'ManagedEnvironmentNotFound'];

/**
 * Only matches codes that prove the resource is gone. Other 404s, such as "SubscriptionNotFound", do not.
 */
export function isNotFoundError(error: unknown): error is RestError {
    return isRestError(error) && error.statusCode === 404 && !!error.code && notFoundCodes.includes(error.code);
}

/**
 * The tree can still list a resource that was deleted elsewhere. A delete request can't be relied on to report this because ARM may answer it with a 204.
 */
export async function throwIfNotFound(getResource: () => Promise<unknown>, notFoundMessage: string): Promise<void> {
    try {
        await getResource();
    } catch (error) {
        throw isNotFoundError(error) ? new Error(notFoundMessage, { cause: error }) : error;
    }
}
