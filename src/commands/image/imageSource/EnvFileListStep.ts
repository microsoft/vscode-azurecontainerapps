/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { type EnvironmentVar } from "@azure/arm-appcontainers";
import { ActivityChildItem, ActivityChildType, AzExtFsExtra, AzureWizardPromptStep, activityInfoContext, activityInfoIcon, activitySuccessContext, activitySuccessIcon, createContextValue, prependOrInsertAfterLastInfoChild, type ActivityInfoChild, type ConfirmationViewProperty } from "@microsoft/vscode-azext-utils";
import { parse, type DotenvParseOutput } from "dotenv";
import { RelativePattern, workspace, type Uri, type WorkspaceFolder } from "vscode";
import { ImageSource, envFileGlobPattern } from "../../../constants";
import { ext } from "../../../extensionVariables";
import { type EnvironmentVariableTelemetryProps as TelemetryProps } from "../../../telemetry/ImageSourceTelemetryProps";
import { type SetTelemetryProps } from "../../../telemetry/SetTelemetryProps";
import { localize } from "../../../utils/localize";
import { selectWorkspaceFile } from "../../../utils/workspaceUtils";
import { updateLoadingViewProgress } from "../../../webviews/SharedViewState";
import { type EnvironmentVariablesContext } from "../../environmentVariables/EnvironmentVariablesContext";

export interface EnvFileListStepOptions {
    suppressSkipPick?: boolean;
}

export enum SetEnvironmentVariableOption {
    NoDotEnv = 'noDotEnv',
    SkipForNow = 'skipForNow',
    ProvideFile = 'provideFile',
    UseExisting = 'useExisting'
}

type EnvFileListContext = EnvironmentVariablesContext & SetTelemetryProps<TelemetryProps>;

const allEnvFilesGlobPattern: string = `**/${envFileGlobPattern}`;
const envFileListStepContext: string = 'envFileListStepItem';

export class EnvFileListStep<T extends EnvFileListContext> extends AzureWizardPromptStep<T> {
    private _setEnvironmentVariableOption?: SetEnvironmentVariableOption;
    private _usedExistingWithoutPrompt?: boolean;

    constructor(public readonly options?: EnvFileListStepOptions) {
        super();
    }

    public async configureBeforePrompt(context: T): Promise<void> {
        if (context.environmentVariables?.length === 0) {
            context.telemetry.properties.environmentVariableFileCount = '0';

            const existingData = this.getExistingData(context);
            if (existingData?.length) {
                context.environmentVariables = existingData;
                this._usedExistingWithoutPrompt = true;
                this._setEnvironmentVariableOption = SetEnvironmentVariableOption.UseExisting;
            } else {
                this._setEnvironmentVariableOption = SetEnvironmentVariableOption.NoDotEnv;
            }
            this.outputLogs(context, this._setEnvironmentVariableOption);
        }
    }

    public undo(context: T): void {
        // The wizard only resets values that were unset before this step, so restore the initial empty list ourselves.
        // Otherwise, going back and choosing a different container app would deploy the previous app's variables.
        if (this._usedExistingWithoutPrompt) {
            context.environmentVariables = [];
            this._usedExistingWithoutPrompt = false;
        }
    }

    public async prompt(context: T): Promise<void> {
        const existingData = context.template?.containers?.[context.containersIdx ?? 0].env ?? context.containerApp?.template?.containers?.[context.containersIdx ?? 0].env;
        context.envPath ??= await this.promptForEnvPath(context, !!existingData /** showHasExistingData */);

        if (context.envPath) {
            context.environmentVariables = await this.parseEnvironmentVariablesFromEnvPath(context.envPath);
        } else if (existingData) {
            context.environmentVariables = existingData;
            this._setEnvironmentVariableOption = SetEnvironmentVariableOption.UseExisting;
        } else {
            this._setEnvironmentVariableOption = SetEnvironmentVariableOption.SkipForNow;
        }

        if (this._setEnvironmentVariableOption) {
            this.outputLogs(context, this._setEnvironmentVariableOption);
        }

        updateLoadingViewProgress(localize('resolvedEnvironmentVariables', 'Resolved environment variables'));
    }

    public shouldPrompt(context: T): boolean {
        return context.imageSource !== ImageSource.QuickstartImage && context.environmentVariables === undefined;
    }

    public confirmationViewProperty(context: T): ConfirmationViewProperty {
        return {
            name: localize('environmentVariables', 'Environment Variables'),
            value: context.envPath ?? localize('useExisting', 'Use existing configuration'),
            contextPropertyName: 'envPath'
        };
    }

    private getExistingData(context: T): EnvironmentVar[] | undefined {
        const containersIdx: number = context.containersIdx ?? 0;
        return context.template?.containers?.[containersIdx]?.env ?? context.containerApp?.template?.containers?.[containersIdx]?.env;
    }

    private async promptForEnvPath(context: T, showHasExistingData?: boolean): Promise<string | undefined> {
        const placeHolder: string = localize('setEnvVar', 'Select a {0} file to set the environment variables for the container instance', '.env');
        const skipLabel: string | undefined = showHasExistingData ? localize('useExisting', 'Use existing configuration') : undefined;

        return await selectWorkspaceFile(context, placeHolder,
            /* eslint-disable-next-line @typescript-eslint/naming-convention */
            { filters: { 'env file': ['env', 'env.*'] }, allowSkip: !this.options?.suppressSkipPick, skipLabel }, allEnvFilesGlobPattern);
    }

    private async parseEnvironmentVariablesFromEnvPath(envPath: string | undefined): Promise<EnvironmentVar[]> {
        if (!envPath || !await AzExtFsExtra.pathExists(envPath)) {
            this._setEnvironmentVariableOption = SetEnvironmentVariableOption.SkipForNow;
            return [];
        }

        this._setEnvironmentVariableOption = SetEnvironmentVariableOption.ProvideFile;
        return await EnvFileListStep.parseEnvironmentVariablesFromEnvPath(envPath);
    }

    public static async parseEnvironmentVariablesFromEnvPath(envPath: string | undefined): Promise<EnvironmentVar[]> {
        if (!envPath || !await AzExtFsExtra.pathExists(envPath)) {
            return [];
        }

        const data: string = await AzExtFsExtra.readFile(envPath);
        const envData: DotenvParseOutput = parse(data);
        return Object.keys(envData).map(name => { return { name, value: envData[name] }; });
    }

    public static async workspaceHasEnvFile(rootFolder?: WorkspaceFolder): Promise<boolean> {
        let envFileUris: Uri[];
        if (rootFolder) {
            const relativePattern: RelativePattern = new RelativePattern(rootFolder, allEnvFilesGlobPattern);
            envFileUris = await workspace.findFiles(relativePattern);
        } else {
            envFileUris = await workspace.findFiles(allEnvFilesGlobPattern);
        }
        return !!envFileUris.length;
    }

    private outputLogs(context: T, setEnvironmentVariableOption: SetEnvironmentVariableOption): void {
        context.telemetry.properties.setEnvironmentVariableOption = setEnvironmentVariableOption;

        if (
            setEnvironmentVariableOption === SetEnvironmentVariableOption.NoDotEnv ||
            setEnvironmentVariableOption === SetEnvironmentVariableOption.SkipForNow
        ) {
            context.activityChildren?.push(
                new ActivityChildItem({
                    label: localize('skipEnvVarsLabel',
                        'Skip environment variable configuration' +
                        (setEnvironmentVariableOption === SetEnvironmentVariableOption.NoDotEnv ? ' (no .env files found)' : '')
                    ),
                    description: '0s',
                    contextValue: createContextValue([envFileListStepContext, setEnvironmentVariableOption, activitySuccessContext]),
                    activityType: ActivityChildType.Success,
                    iconPath: activitySuccessIcon,
                    stepId: this.id
                })
            );

            const logMessage: string = localize('skippedEnvVarsMessage',
                'Skipped environment variable configuration for the container app' +
                (setEnvironmentVariableOption === SetEnvironmentVariableOption.NoDotEnv ? ' because no .env files were detected.' : '.')
            );
            ext.outputChannel.appendLog(logMessage);
        } else if (setEnvironmentVariableOption === SetEnvironmentVariableOption.ProvideFile) {
            context.activityChildren?.push(
                new ActivityChildItem({
                    label: localize('saveEnvVarsFileLabel', 'Save environment variables from provided .env file'),
                    description: '0s',
                    contextValue: createContextValue([envFileListStepContext, activitySuccessContext]),
                    activityType: ActivityChildType.Success,
                    iconPath: activitySuccessIcon,
                    stepId: this.id
                })
            );
            // Draft commands update the revision draft, whose variables can differ from the existing data
            const replacesExisting: boolean = !context.isDraftCommand && !!this.getExistingData(context)?.length;
            ext.outputChannel.appendLog(replacesExisting ?
                localize('replaceEnvVarsFileMessage', 'Existing environment variables will be replaced using provided .env file "{0}".', context.envPath) :
                localize('savedEnvVarsFileMessage', 'Saved environment variables using provided .env file "{0}".', context.envPath));
        } else if (setEnvironmentVariableOption === SetEnvironmentVariableOption.UseExisting) {
            prependOrInsertAfterLastInfoChild(context,
                new ActivityChildItem({
                    label: localize('useExistingEnvVarsLabel', 'Use existing environment variable configuration'),
                    contextValue: createContextValue([envFileListStepContext, activityInfoContext]),
                    activityType: ActivityChildType.Info,
                    iconPath: activityInfoIcon,
                    stepId: this.id
                }) as ActivityInfoChild,
            );
            ext.outputChannel.appendLog(context.isDraftCommand ?
                localize('useExistingEnvVarsMessage', 'Used existing environment variable configuration.') :
                localize('keepExistingEnvVarsMessage', 'Existing environment variables will be kept for the updated container.'));
        }
    }
}
