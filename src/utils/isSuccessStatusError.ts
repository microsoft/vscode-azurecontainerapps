/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.md in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { parseError } from "@microsoft/vscode-azext-utils";

/**
 * The SDK can throw for a successful response, e.g. "Received unexpected HTTP status code 204 while polling".
 * Returns true only for a numeric 2xx code. Text codes such as "ResourceNotFound" are real failures.
 */
export function isSuccessStatusError(error: unknown): boolean {
    const statusCode: number = Number(parseError(error).errorType);
    return statusCode >= 200 && statusCode < 300;
}
