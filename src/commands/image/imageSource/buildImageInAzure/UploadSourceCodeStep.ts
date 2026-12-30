/*---------------------------------------------------------------------------------------------
*  Copyright (c) Microsoft Corporation. All rights reserved.
*  Licensed under the MIT License. See License.md in the project root for license information.
*--------------------------------------------------------------------------------------------*/

import { getResourceGroupFromId } from '@microsoft/vscode-azext-azureutils';
import { ActivityChildItem, ActivityChildType, AzExtFsExtra, AzureWizardExecuteStep, activityFailContext, activityFailIcon, activityInfoContext, activityProgressContext, activityProgressIcon, activitySuccessContext, activitySuccessIcon, createContextValue, nonNullValue, type ActivityChildItemOptions, type ExecuteActivityOutput } from '@microsoft/vscode-azext-utils';
import { rm } from 'fs/promises';
import * as path from 'path';
import * as tar from 'tar';
import { ThemeColor, ThemeIcon, TreeItemCollapsibleState, type Progress } from 'vscode';
import { ext } from '../../../../extensionVariables';
import { createContainerRegistryManagementClient } from '../../../../utils/azureClients';
import { localize } from '../../../../utils/localize';
import { isPathInside } from '../../../../utils/pathUtils';
import { type BuildImageInAzureImageSourceContext } from './BuildImageInAzureImageSourceContext';

const vcsIgnoreList = ['.git', '.gitignore', '.bzr', 'bzrignore', '.hg', '.hgignore', '.svn'];
const uploadSourceCodeStepContext: string = 'uploadSourceCodeStepItem';

export class UploadSourceCodeStep<T extends BuildImageInAzureImageSourceContext> extends AzureWizardExecuteStep<T> {
    public priority: number = 530;
    /** Path to a directory containing a custom Dockerfile that we sometimes build and upload for the user */
    private _customDockerfileDirPath?: string;
    /** Relative path of src folder from rootFolder and what gets deployed */
    private _sourceFilePath: string;

    public async execute(context: T, progress: Progress<{ message?: string | undefined; increment?: number | undefined }>): Promise<void> {
        try {
            await this.uploadSourceCode(context, progress);
        } finally {
            await this.deleteTempDir(context);
        }
    }

    private async uploadSourceCode(context: T, progress: Progress<{ message?: string | undefined; increment?: number | undefined }>): Promise<void> {
        this._sourceFilePath = context.rootFolder.uri.fsPath === context.srcPath ? '.' : path.relative(context.rootFolder.uri.fsPath, context.srcPath);
        context.telemetry.properties.sourceDepth = this._sourceFilePath === '.' ? '0' : String(this._sourceFilePath.split(path.sep).length);

        if (!isPathInside(context.srcPath, context.dockerfilePath)) {
            throw new Error(localize('dockerfileOutsideSource', 'The Dockerfile must be inside the source directory "{0}".', context.srcPath));
        }

        context.registryName = nonNullValue(context.registry?.name);
        context.resourceGroupName = getResourceGroupFromId(nonNullValue(context.registry?.id));
        context.client = await createContainerRegistryManagementClient(context);

        progress.report({ message: localize('uploadingSourceCode', 'Uploading source code...') });

        const source: string = path.join(context.rootFolder.uri.fsPath, this._sourceFilePath);
        let items = await AzExtFsExtra.readDirectory(source);
        items = items.filter(i => !vcsIgnoreList.includes(i.name));

        await this.buildCustomDockerfileIfNecessary(context);
        if (this._customDockerfileDirPath) {
            // Create an uncompressed tarball with the base project
            const tempTarFilePath: string = context.tarFilePath.replace(/\.tar\.gz/, '.tar');
            await tar.c({ cwd: source, file: tempTarFilePath }, items.map(i => path.relative(source, i.fsPath)));

            // Append/Overwrite the original Dockerfile with the custom one that was made
            await tar.r({ cwd: this._customDockerfileDirPath, file: tempTarFilePath }, [path.relative(source, context.dockerfilePath)]);

            // Create the final compressed version
            // Note: Noticed some hanging issues when using the async version to add existing tar archives;
            // however, the issues seem to disappear when utilizing the sync version
            tar.createSync({ cwd: context.tempDirPath, gzip: true, file: context.tarFilePath }, [`@${path.basename(tempTarFilePath)}`]);
        } else {
            await tar.c({ cwd: source, gzip: true, file: context.tarFilePath }, items.map(i => path.relative(source, i.fsPath)));
        }

        const sourceUploadLocation = await context.client.registries.getBuildSourceUploadUrl(context.resourceGroupName, context.registryName);
        const uploadUrl: string = nonNullValue(sourceUploadLocation.uploadUrl);
        const relativePath: string = nonNullValue(sourceUploadLocation.relativePath);

        const storageBlob = await import('@azure/storage-blob');
        const blobClient = new storageBlob.BlockBlobClient(uploadUrl);
        await blobClient.uploadFile(context.tarFilePath);

        context.uploadedSourceLocation = relativePath;
    }

    public shouldExecute(context: T): boolean {
        return !context.uploadedSourceLocation;
    }

    /**
     * Only warns if it fails, so it never stops the deploy or hides an earlier error
     */
    private async deleteTempDir(context: T): Promise<void> {
        try {
            await rm(context.tempDirPath, { recursive: true, force: true, maxRetries: 3 });
        } catch {
            ext.outputChannel.appendLog(localize('errorDeletingTempFolder', 'Warning: Could not remove the temporary folder "{0}". Try removing it manually at a later time.', context.tempDirPath));
        }
    }

    /**
     * Checks and creates a custom Dockerfile if necessary to be used in place of the original
     * @populates this._customDockerfileDirPath
     */
    private async buildCustomDockerfileIfNecessary(context: T): Promise<void> {
        // Build a custom Dockerfile if it has ACR's unsupported `--platform` flag
        // See: https://github.com/Azure/acr/issues/697
        const platformRegex: RegExp = /^(FROM.*)\s--platform=\S+(.*)$/gm;
        let dockerfileContent: string = await AzExtFsExtra.readFile(context.dockerfilePath);

        if (!platformRegex.test(dockerfileContent)) {
            context.telemetry.properties.buildCustomDockerfile = 'false';
            return;
        }

        context.telemetry.properties.buildCustomDockerfile = 'true';
        ext.outputChannel.appendLog(localize('removePlatformFlag', 'Detected a "--platform" flag in the Dockerfile. This flag is not supported in ACR. Attempting to provide a Dockerfile with the "--platform" flag removed.'));
        dockerfileContent = dockerfileContent.replace(platformRegex, '$1$2');

        const customDockerfileDirPath: string = path.join(context.tempDirPath, 'dockerfile');
        const dockerfileRelativePath: string = path.relative(context.srcPath, context.dockerfilePath);
        const customDockerfilePath = path.join(customDockerfileDirPath, dockerfileRelativePath);
        await AzExtFsExtra.writeFile(customDockerfilePath, dockerfileContent);

        this._customDockerfileDirPath = customDockerfileDirPath;
    }

    public createSuccessOutput(context: T): ExecuteActivityOutput {
        const baseTreeItemOptions: ActivityChildItemOptions = {
            label: localize('uploadSourceCodeLabel', 'Upload source code from "{1}" directory to registry "{0}"', context.registry?.name, this._sourceFilePath),
            contextValue: createContextValue([uploadSourceCodeStepContext, activitySuccessContext]),
            activityType: ActivityChildType.Success,
            iconPath: activitySuccessIcon,
        };

        let parentTreeItem: ActivityChildItem | undefined;
        if (this._customDockerfileDirPath) {
            parentTreeItem = new ActivityChildItem({ ...baseTreeItemOptions, initialCollapsibleState: TreeItemCollapsibleState.Expanded });
            parentTreeItem.getChildren = () => {
                const removePlatformFlagItem = new ActivityChildItem({
                    label: localize('removePlatformFlag', 'Remove unsupported ACR "--platform" flag'),
                    contextValue: createContextValue(['removePlatformFlagItem', activityInfoContext]),
                    activityType: ActivityChildType.Info,
                    iconPath: new ThemeIcon('dash', new ThemeColor('terminal.ansiWhite')),
                });
                return Promise.resolve([removePlatformFlagItem]);
            };
        }

        return {
            item: parentTreeItem ?? new ActivityChildItem({ ...baseTreeItemOptions }),
            message: localize('uploadedSourceCodeSuccess', 'Uploaded source code from "{1}" directory to registry "{0}" for remote build.', context.registry?.name, this._sourceFilePath)
        };
    }

    public createProgressOutput(context: T): ExecuteActivityOutput {
        return {
            item: new ActivityChildItem({
                label: localize('uploadSourceCodeLabelProgress', 'Upload workspace source code to registry "{0}"', context.registry?.name),
                contextValue: createContextValue([uploadSourceCodeStepContext, activityProgressContext]),
                activityType: ActivityChildType.Progress,
                iconPath: activityProgressIcon,
            }),
        };
    }

    public createFailOutput(context: T): ExecuteActivityOutput {
        return {
            item: new ActivityChildItem({
                label: localize('uploadSourceCodeLabel', 'Upload source code from "{1}" directory to registry "{0}"', context.registry?.name, this._sourceFilePath),
                contextValue: createContextValue([uploadSourceCodeStepContext, activityFailContext]),
                activityType: ActivityChildType.Fail,
                iconPath: activityFailIcon,
                isParent: true,
            }),
            message: localize('uploadedSourceCodeFail', 'Failed to upload source code from "{1}" directory to registry "{0}" for remote build.', context.registry?.name, this._sourceFilePath)
        };
    }
}
