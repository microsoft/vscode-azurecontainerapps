/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AzExtUserInput, UserCancelledError, isCopilotUserInput, type IActionContext, type IAzureQuickPickItem, type IAzureQuickPickOptions } from "@microsoft/vscode-azext-utils";
import { basename, relative } from "path";
import { RelativePattern, Uri, workspace, type OpenDialogOptions, type WorkspaceFolder } from "vscode";
import { browseItem, dockerfileGlobPattern, envFileGlobPattern } from "../constants";
import { type SetTelemetryProps } from "../telemetry/SetTelemetryProps";
import { type WorkspaceFileTelemetryProps as TelemetryProps } from "../telemetry/WorkspaceFileTelemetryProps";
import { localize } from "./localize";
import { getExternalPaths, isPathInside } from "./pathUtils";

interface SelectWorkspaceFileOptions extends OpenDialogOptions {
    /**
     * Include a 'skipForNow` option in the prompting.  Selection of `skipForNow` should correspond to a value of `undefined`
     */
    allowSkip?: boolean;
    /**
     * Optional label for the 'skipForNow' option; will default to 'Skip for now' if not provided
     */
    skipLabel?: string;
    /**
     * If searching through the workspace file path returns only one matching result, automatically return its path without additional prompting
     */
    autoSelectIfOne?: boolean;
}

/**
 * Opens a quick pick menu with files matching the file extension filters provided, otherwise shows files in the current workspace.
 *
 * @returns Returns a string representing the workspace file path chosen.  A return of undefined is only possible when the `allowSkip` option is set to true.
 */
export async function selectWorkspaceFile(
    context: IActionContext & SetTelemetryProps<TelemetryProps> & { rootFolder?: WorkspaceFolder },
    placeHolder: string,
    options: SelectWorkspaceFileOptions,
    globPattern?: string
): Promise<string | undefined> {
    const quickPicks: IAzureQuickPickItem<string | undefined>[] = [];
    const rootFolder: WorkspaceFolder | undefined = context.rootFolder ?? (workspace.workspaceFolders?.length === 1 ? workspace.workspaceFolders[0] : undefined);

    if (rootFolder) {
        const pattern: RelativePattern = new RelativePattern(rootFolder, globPattern ?? '**/*');
        const files: Uri[] = await workspace.findFiles(pattern);

        // If dockerfile(s), log the count
        if (globPattern === dockerfileGlobPattern || globPattern === `**/${dockerfileGlobPattern}`) {
            context.telemetry.properties.dockerfileCount = String(files.length);
        }

        // If environment variable file(s), log the count
        if (globPattern === envFileGlobPattern || globPattern === `**/${envFileGlobPattern}`) {
            context.telemetry.properties.environmentVariableFileCount = String(files.length);
        }

        if (options.autoSelectIfOne && files.length === 1) {
            await confirmExternalPaths(context, rootFolder, [files[0].fsPath]);
            return files[0].fsPath;
        }

        quickPicks.push(...files.map((uri: Uri) => {
            return {
                label: basename(uri.path),
                description: relative(pattern.baseUri.path, uri.path),
                data: uri.fsPath
            };
        }));
    }

    quickPicks.push(browseItem);

    const skipForNow: string = 'skipForNow';
    if (options.allowSkip) {
        quickPicks.push({
            label: options.skipLabel ?? localize('skipForNow', '$(clock) Skip for now'),
            description: '',
            data: skipForNow
        });
    }

    return await quickPickWithBrowse(context, quickPicks, { placeHolder }, options, rootFolder, skipForNow);
}

/**
 * Shows a quick pick that includes a "Browse..." option. If the user selects "Browse..." and then
 * cancels the native file picker dialog, re-prompts the quick pick instead of exiting the wizard.
 *
 * @param rootFolder - Asks before returning a listed pick that links outside of this folder. Never asks about browsed paths
 * @param skipValue - If the selected item's data matches this value, returns `undefined` (used for "Skip for now")
 */
export async function quickPickWithBrowse(
    context: IActionContext,
    picks: IAzureQuickPickItem<string | undefined>[],
    quickPickOptions: IAzureQuickPickOptions,
    openDialogOptions: OpenDialogOptions,
    rootFolder: WorkspaceFolder | undefined,
    skipValue?: string,
): Promise<string | undefined> {
    while (true) {
        const input: string | undefined = (await context.ui.showQuickPick(picks, quickPickOptions)).data;
        if (skipValue && input === skipValue) {
            return undefined;
        } else if (input) {
            // Picks that are visibly outside come from an earlier choice, so only ask about links
            if (rootFolder && isPathInside(rootFolder.uri.fsPath, input)) {
                await confirmExternalPaths(context, rootFolder, [input]);
            }
            return input;
        } else {
            try {
                return (await context.ui.showOpenDialog(openDialogOptions))[0].fsPath;
            } catch (e) {
                if (e instanceof UserCancelledError) {
                    continue;
                }
                throw e;
            }
        }
    }
}

/**
 * Asks before using files or folders that resolve outside of the workspace folder.
 */
export async function confirmExternalPaths(context: IActionContext, rootFolder: WorkspaceFolder, targetPaths: string[]): Promise<void> {
    const externalPaths: string[] = await getExternalPaths(rootFolder.uri.fsPath, targetPaths);
    if (!externalPaths.length) {
        return;
    }

    // Copilot answers prompts itself, so always show this one to the user
    const ui = isCopilotUserInput(context) ? new AzExtUserInput(context) : context.ui;
    await ui.showWarningMessage(
        localize('confirmExternalPaths', 'This will use files outside the workspace folder "{0}". Do you want to continue?', rootFolder.name),
        { modal: true, detail: externalPaths.join('\n\n'), stepName: 'confirmExternalPaths' },
        { title: localize('continue', 'Continue') },
    );
}

export async function getRootWorkspaceFolder(context: IActionContext, placeHolder?: string): Promise<WorkspaceFolder | undefined> {
    if (!workspace.workspaceFolders?.length) {
        return undefined;
    } else if (workspace.workspaceFolders?.length === 1) {
        return workspace.workspaceFolders[0];
    } else {
        return await context.ui.showWorkspaceFolderPick({ placeHolder });
    }
}

export function getWorkspaceFolderFromPath(path: string): WorkspaceFolder | undefined {
    return workspace.workspaceFolders?.find(folder => folder.uri.fsPath === Uri.file(path).fsPath);
}
