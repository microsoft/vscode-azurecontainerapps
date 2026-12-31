/*---------------------------------------------------------------------------------------------
*  Copyright (c) Microsoft Corporation. All rights reserved.
*  Licensed under the MIT License. See License.md in the project root for license information.
*--------------------------------------------------------------------------------------------*/

import { AzureWizardExecuteStep } from "@microsoft/vscode-azext-utils";
import { mkdtemp } from 'fs/promises';
import * as os from 'os';
import * as path from "path";
import { type BuildImageInAzureImageSourceContext } from "./BuildImageInAzureImageSourceContext";

export class TarFileStep extends AzureWizardExecuteStep<BuildImageInAzureImageSourceContext> {
    public priority: number = 520;

    public async execute(context: BuildImageInAzureImageSourceContext): Promise<void> {
        context.tempDirPath = await mkdtemp(path.join(os.tmpdir(), 'aca-source-'));
        context.tarFilePath = path.join(context.tempDirPath, 'source.tar.gz');
    }

    public shouldExecute(context: BuildImageInAzureImageSourceContext): boolean {
        return !context.tarFilePath;
    }
}
