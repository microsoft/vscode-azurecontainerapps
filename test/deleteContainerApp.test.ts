/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.md in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { KnownActiveRevisionsMode } from '@azure/arm-appcontainers';
import { RestError } from '@azure/core-rest-pipeline';
import { Environment } from '@azure/ms-rest-azure-env';
import { uiUtils } from '@microsoft/vscode-azext-azureutils';
import { createTestActionContext, DialogResponses, parseError, TreeElementStateManager, type IActionContext } from '@microsoft/vscode-azext-utils';
import { type AzureResource, type AzureSubscription } from '@microsoft/vscode-azureresources-api';
import * as assert from 'assert';
import { createServer, type Server, type ServerResponse } from 'http';
import { type AddressInfo } from 'net';
import { DeleteAllContainerAppsStep } from '../src/commands/deleteContainerApp/DeleteAllContainerAppsStep';
import { type IDeleteContainerAppWizardContext } from '../src/commands/deleteContainerApp/IDeleteContainerAppWizardContext';
import { DeleteManagedEnvironmentStep } from '../src/commands/deleteManagedEnvironment/DeleteManagedEnvironmentStep';
import { deleteManagedEnvironment } from '../src/commands/deleteManagedEnvironment/deleteManagedEnvironment';
import { type IDeleteManagedEnvironmentContext } from '../src/commands/deleteManagedEnvironment/IDeleteManagedEnvironmentContext';
import { ext } from '../src/extensionVariables';
import { ContainerAppItem, type ContainerAppModel } from '../src/tree/ContainerAppItem';
import { ManagedEnvironmentItem } from '../src/tree/ManagedEnvironmentItem';

suite('Delete container apps and environments', () => {
    let originalOutputChannel: typeof ext.outputChannel;
    let logs: string[];

    setup(() => {
        logs = [];
        originalOutputChannel = ext.outputChannel;
        ext.outputChannel = { appendLog: (message: string) => { logs.push(message); } } as typeof ext.outputChannel;
    });

    teardown(() => {
        ext.outputChannel = originalOutputChannel;
    });

    // These run the real SDK against a local server, so the errors have the shape that the SDK really throws
    suite('execute steps', () => {
        let server: Server;
        let respond: (response: ServerResponse, method: string | undefined, endpoint: string) => void;
        let requests: string[];

        suiteSetup(async function (this: Mocha.Context): Promise<void> {
            // The clients load the SDK on first use, which can take longer than the timeout of a single test
            this.timeout(60 * 1000);
            await import('@azure/arm-appcontainers');

            server = createServer((request, response) => {
                requests.push(`${request.method} ${request.url?.split('?')[0]}`);
                respond(response, request.method, getEndpoint());
            });
            await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        });

        setup(() => { requests = []; });

        suiteTeardown(async () => {
            server.closeAllConnections();
            await new Promise<void>(resolve => server.close(() => resolve()));
        });

        function getEndpoint(): string {
            return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        }

        function send(response: ServerResponse, status: number, body?: unknown): void {
            response.statusCode = status;
            if (body) {
                response.setHeader('content-type', 'application/json');
            }
            response.end(body ? JSON.stringify(body) : undefined);
        }

        async function createContext() {
            return {
                ...await createTestActionContext(),
                subscription: {
                    subscriptionId: 'subscription',
                    environment: { resourceManagerEndpointUrl: getEndpoint() },
                },
                resourceGroupName: 'resource-group',
            };
        }

        const steps = [
            {
                name: 'container app',
                deletedLog: 'Deleted container app "app".',
                execute: async () => {
                    const context = { ...await createContext(), containerApps: [{ name: 'app', resourceGroup: 'resource-group' }] } as unknown as IDeleteContainerAppWizardContext;
                    await new DeleteAllContainerAppsStep().execute(context, { report: () => undefined });
                },
            },
            {
                name: 'environment',
                deletedLog: 'Deleted container apps environment "environment".',
                execute: async () => {
                    const context = { ...await createContext(), managedEnvironmentName: 'environment', containerApps: [] } as unknown as IDeleteManagedEnvironmentContext;
                    await new DeleteManagedEnvironmentStep().execute(context, { report: () => undefined });
                },
            },
        ];

        for (const { name, deletedLog, execute } of steps) {
            test(`${name}: a text error code fails and is not logged as deleted`, async () => {
                respond = response => send(response, 404, { error: { code: 'ResourceNotFound', message: 'Not found.' } });

                await assert.rejects(execute(), error => parseError(error).errorType === 'ResourceNotFound');
                assert.deepStrictEqual(logs, []);
            });

            test(`${name}: a numeric error code fails and is not logged as deleted`, async () => {
                respond = response => send(response, 409);

                await assert.rejects(execute(), error => parseError(error).errorType === '409');
                assert.deepStrictEqual(logs, []);
            });

            test(`${name}: an accepted delete that later fails is not logged as deleted`, async () => {
                respond = (response, method, endpoint) => {
                    if (method === 'DELETE') {
                        response.setHeader('azure-asyncoperation', `${endpoint}/operation`);
                        send(response, 202);
                    } else {
                        send(response, 200, { status: 'Failed', error: { code: 'DeleteFailed', message: 'Could not delete.' } });
                    }
                };

                await assert.rejects(execute(), /Could not delete/);
                assert.deepStrictEqual(logs, []);
            });

            test(`${name}: a 2xx response that the SDK throws is logged as deleted`, async () => {
                // The SDK only expects 200, 202 or 204
                respond = response => send(response, 201);

                await execute();
                assert.deepStrictEqual(logs, [deletedLog]);
            });

            test(`${name}: a successful delete is logged as deleted`, async () => {
                respond = response => send(response, 204);

                await execute();
                assert.deepStrictEqual(logs, [deletedLog]);
            });
        }

        test('deletes each container app in its own resource group', async () => {
            respond = response => send(response, 204);
            const context = {
                ...await createContext(),
                containerApps: [{ name: 'app', resourceGroup: 'group-1' }, { name: 'app', resourceGroup: 'group-2' }],
            } as unknown as IDeleteContainerAppWizardContext;

            await new DeleteAllContainerAppsStep().execute(context, { report: () => undefined });
            assert.deepStrictEqual(requests, [
                'DELETE /subscriptions/subscription/resourceGroups/group-1/providers/Microsoft.App/containerApps/app',
                'DELETE /subscriptions/subscription/resourceGroups/group-2/providers/Microsoft.App/containerApps/app',
            ]);
        });

        suite('apps of an environment', () => {
            const groupPath = '/subscriptions/subscription/resourceGroups/group/providers/Microsoft.App/containerApps';
            const environmentId = '/subscriptions/subscription/resourceGroups/group/providers/Microsoft.App/managedEnvironments/environment';

            function sendApp(response: ServerResponse, managedEnvironmentId: string | undefined = environmentId): void {
                send(response, 200, { location: 'eastus', properties: { managedEnvironmentId } });
            }

            async function deleteApps(): Promise<void> {
                const context = {
                    ...await createContext(),
                    containerApps: [{ name: 'app-1', resourceGroup: 'group' }, { name: 'app-2', resourceGroup: 'group' }],
                    managedEnvironmentId: environmentId,
                } as unknown as IDeleteContainerAppWizardContext;
                await new DeleteAllContainerAppsStep().execute(context, { report: () => undefined });
            }

            for (const code of ['ResourceNotFound', 'ResourceGroupNotFound', 'ContainerAppNotFound', 'ManagedEnvironmentNotFound']) {
                test(`skips a missing app without sending a delete and deletes the rest (${code})`, async () => {
                    respond = (response, method) => {
                        if (requests.length === 1) {
                            send(response, 404, { error: { code, message: 'Not found.' } });
                        } else if (method === 'GET') {
                            sendApp(response);
                        } else {
                            send(response, 204);
                        }
                    };

                    await deleteApps();
                    assert.deepStrictEqual(requests, [`GET ${groupPath}/app-1`, `GET ${groupPath}/app-2`, `DELETE ${groupPath}/app-2`]);
                    assert.deepStrictEqual(logs, ['Container app "app-1" no longer exists.', 'Deleted container app "app-2".']);
                });
            }

            const notFoundResponses = [
                {
                    name: 'the delete',
                    sendDelete: (response: ServerResponse) => sendDeleteNotFound(response),
                    extraRequests: [],
                },
                {
                    name: 'a redirected delete',
                    sendDelete: (response: ServerResponse, endpoint: string) => {
                        response.setHeader('location', `${endpoint}/redirected`);
                        send(response, 307);
                    },
                    extraRequests: ['DELETE /redirected'],
                },
                {
                    name: 'checking an accepted delete',
                    sendDelete: (response: ServerResponse, endpoint: string) => {
                        response.setHeader('azure-asyncoperation', `${endpoint}/operation`);
                        send(response, 202);
                    },
                    extraRequests: ['GET /operation'],
                },
            ];

            function sendDeleteNotFound(response: ServerResponse): void {
                send(response, 404, { error: { code: 'ResourceNotFound', message: 'Delete error.' } });
            }

            // Only the delete of app-1 fails. `sendSecondGet` answers the check that follows it.
            function failFirstDelete(sendDelete: (response: ServerResponse, endpoint: string) => void, sendSecondGet: (response: ServerResponse) => void): void {
                respond = (response, method, endpoint) => {
                    const request = requests.at(-1);
                    if (request === 'DELETE /redirected' || request === 'GET /operation') {
                        sendDeleteNotFound(response);
                    } else if (request === `DELETE ${groupPath}/app-1`) {
                        sendDelete(response, endpoint);
                    } else if (method === 'DELETE') {
                        send(response, 204);
                    } else if (request === `GET ${groupPath}/app-1` && requests.length > 1) {
                        sendSecondGet(response);
                    } else {
                        sendApp(response);
                    }
                };
            }

            for (const { name, sendDelete, extraRequests } of notFoundResponses) {
                const firstAppRequests = [`GET ${groupPath}/app-1`, `DELETE ${groupPath}/app-1`, ...extraRequests, `GET ${groupPath}/app-1`];

                test(`deletes the rest and the environment when ${name} returns a 404 and the app is gone`, async () => {
                    failFirstDelete(sendDelete, response => send(response, 404, { error: { code: 'ResourceNotFound', message: 'Not found.' } }));

                    await deleteApps();
                    await steps[1].execute();
                    assert.deepStrictEqual(requests, [
                        ...firstAppRequests,
                        `GET ${groupPath}/app-2`,
                        `DELETE ${groupPath}/app-2`,
                        'DELETE /subscriptions/subscription/resourceGroups/resource-group/providers/Microsoft.App/managedEnvironments/environment',
                    ]);
                    assert.deepStrictEqual(logs, [
                        'Container app "app-1" no longer exists.',
                        'Deleted container app "app-2".',
                        'Deleted container apps environment "environment".',
                    ]);
                });

                test(`stops when ${name} returns a 404 but the app still exists`, async () => {
                    failFirstDelete(sendDelete, response => sendApp(response));

                    await assert.rejects(deleteApps(), /Delete error/);
                    assert.deepStrictEqual(requests, firstAppRequests);
                    assert.deepStrictEqual(logs, []);
                });
            }

            test('stops with the delete error when the app cannot be checked again', async () => {
                failFirstDelete(sendDeleteNotFound, response => send(response, 403, { error: { code: 'AuthorizationFailed', message: 'Forbidden.' } }));

                await assert.rejects(deleteApps(), /Delete error/);
                assert.deepStrictEqual(requests, [`GET ${groupPath}/app-1`, `DELETE ${groupPath}/app-1`, `GET ${groupPath}/app-1`]);
                assert.deepStrictEqual(logs, []);
            });

            test('stops on a 404 that does not prove the app is gone', async () => {
                respond = response => send(response, 404, { error: { code: 'SubscriptionNotFound', message: 'Subscription not found.' } });

                await assert.rejects(deleteApps(), /Subscription not found/);
                assert.deepStrictEqual(requests, [`GET ${groupPath}/app-1`]);
                assert.deepStrictEqual(logs, []);
            });

            test('skips an app that moved to another environment and deletes the rest', async () => {
                respond = (response, method) => {
                    if (method === 'DELETE') {
                        send(response, 204);
                    } else {
                        sendApp(response, requests.length === 1 ? `${environmentId}-2` : environmentId);
                    }
                };

                await deleteApps();
                assert.deepStrictEqual(requests, [`GET ${groupPath}/app-1`, `GET ${groupPath}/app-2`, `DELETE ${groupPath}/app-2`]);
                assert.deepStrictEqual(logs, ['Skipped container app "app-1" because it now belongs to another environment.', 'Deleted container app "app-2".']);
            });

            test('deletes an app when its environment id only differs in case', async () => {
                respond = (response, method) => method === 'DELETE' ? send(response, 204) : sendApp(response, environmentId.toUpperCase());

                await deleteApps();
                assert.deepStrictEqual(logs, ['Deleted container app "app-1".', 'Deleted container app "app-2".']);
            });

            test('stops when the environment id of an app is missing', async () => {
                respond = (response, method) => method === 'DELETE' ? send(response, 204) : send(response, 200, { location: 'eastus', properties: {} });

                await assert.rejects(deleteApps(), /Container app "app-1" was not deleted because its environment could not be verified/);
                assert.deepStrictEqual(requests, [`GET ${groupPath}/app-1`]);
                assert.deepStrictEqual(logs, []);
            });

            test('stops when a delete fails', async () => {
                respond = (response, method) => method === 'GET' ? sendApp(response) : send(response, 409);

                await assert.rejects(deleteApps(), error => parseError(error).errorType === '409');
                assert.deepStrictEqual(requests, [`GET ${groupPath}/app-1`, `DELETE ${groupPath}/app-1`]);
                assert.deepStrictEqual(logs, []);
            });
        });
    });

    suite('commands', () => {
        const environmentId = '/subscriptions/subscription/resourceGroups/resource-group/providers/Microsoft.App/managedEnvironments/environment';
        const appId = '/subscriptions/subscription/resourceGroups/resource-group/providers/Microsoft.App/containerApps/app';
        const originalGet = ContainerAppItem.Get;
        const originalList = ContainerAppItem.List;
        const originalListAllIterator = uiUtils.listAllIterator;
        const originalGetEnvironment = ManagedEnvironmentItem.Get;
        const originalExecute = DeleteAllContainerAppsStep.prototype.execute;
        const originalExecuteEnvironment = DeleteManagedEnvironmentStep.prototype.execute;
        const originalBranchDataProvider = ext.branchDataProvider;
        let originalState: typeof ext.state;
        let originalRgApi: typeof ext.rgApiV2;
        let refreshedIds: string[];
        let activityCount: number;

        const app: ContainerAppModel = {
            id: appId,
            name: 'app',
            location: 'eastus',
            resourceGroup: 'resource-group',
            managedEnvironmentId: environmentId,
            revisionsMode: KnownActiveRevisionsMode.Single,
        };
        const subscription: AzureSubscription = {
            subscriptionId: 'subscription',
            tenantId: 'tenant',
            name: 'subscription',
            environment: Environment.AzureCloud,
            isCustomCloud: false,
            authentication: {
                getSession: async () => undefined,
                getSessionWithScopes: async () => undefined,
            },
        };

        setup(() => {
            refreshedIds = [];
            activityCount = 0;
            originalState = ext.state;
            originalRgApi = ext.rgApiV2;
            ext.state = new TreeElementStateManager();
            for (const id of [appId, environmentId]) {
                ext.state.wrapItemInStateHandling({ id, getTreeItem: () => ({ label: id }) }, () => { refreshedIds.push(id); });
            }
            ext.rgApiV2 = { activity: { registerActivity: async () => { activityCount += 1; } } } as unknown as typeof ext.rgApiV2;
        });

        teardown(() => {
            ContainerAppItem.Get = originalGet;
            ContainerAppItem.List = originalList;
            Object.assign(uiUtils, { listAllIterator: originalListAllIterator });
            ManagedEnvironmentItem.Get = originalGetEnvironment;
            DeleteAllContainerAppsStep.prototype.execute = originalExecute;
            DeleteManagedEnvironmentStep.prototype.execute = originalExecuteEnvironment;
            ext.branchDataProvider = originalBranchDataProvider;
            ext.state.dispose();
            ext.state = originalState;
            ext.rgApiV2 = originalRgApi;
        });

        async function deleteApp(): Promise<void> {
            const context: IActionContext & { suppressPrompt?: boolean } = await createTestActionContext();
            context.suppressPrompt = true;
            await new ContainerAppItem(subscription, app).delete(context);
        }

        const environment = { id: environmentId, name: 'environment', resourceGroup: 'resource-group', location: 'eastus' };

        async function deleteEnvironment(prompts: string[]): Promise<void> {
            const context: IActionContext = await createTestActionContext();
            // Which prompt is shown depends on the `deleteConfirmation` setting
            context.ui = {
                onDidFinishPrompt: () => ({ dispose: () => undefined }),
                showWarningMessage: async (message: string) => { prompts.push(message); return DialogResponses.deleteResponse; },
                showInputBox: async (options: { prompt: string }) => { prompts.push(options.prompt); return 'environment'; },
            } as unknown as IActionContext['ui'];
            await deleteManagedEnvironment(context, new ManagedEnvironmentItem(subscription, {} as AzureResource, environment));
        }

        test('says that a missing app no longer exists and only refreshes its environment', async () => {
            let deleted = false;
            ContainerAppItem.Get = async () => { throw new RestError('Not found.', { code: 'ResourceNotFound', statusCode: 404 }); };
            DeleteAllContainerAppsStep.prototype.execute = async () => { deleted = true; };

            await assert.rejects(deleteApp(), { message: 'Container app "app" no longer exists.' });
            assert.strictEqual(deleted, false);
            assert.strictEqual(activityCount, 0);
            // Refreshing the app itself would load the children of a missing app and show a second error
            assert.deepStrictEqual(refreshedIds, [environmentId]);
        });

        test('does not report an app as missing when the lookup fails for another reason', async () => {
            const expected = new RestError('Forbidden.', { code: 'AuthorizationFailed', statusCode: 403 });
            ContainerAppItem.Get = async () => { throw expected; };

            await assert.rejects(deleteApp(), error => error === expected);
            assert.strictEqual(activityCount, 0);
        });

        test('refreshes the environment when the delete fails', async () => {
            const expected = new Error('Conflict');
            ContainerAppItem.Get = async () => app;
            DeleteAllContainerAppsStep.prototype.execute = async () => { throw expected; };

            await assert.rejects(deleteApp(), error => error === expected);
            assert.strictEqual(activityCount, 1);
            assert.deepStrictEqual(refreshedIds, [appId, environmentId]);
        });

        test('deletes an existing app', async () => {
            let deleted = false;
            ContainerAppItem.Get = async () => app;
            DeleteAllContainerAppsStep.prototype.execute = async () => { deleted = true; };

            await deleteApp();
            assert.strictEqual(deleted, true);
            assert.strictEqual(activityCount, 1);
            assert.deepStrictEqual(refreshedIds, [appId, environmentId]);
        });

        test('deletes the apps of an environment in their own resource groups', async () => {
            const prompts: string[] = [];
            let containerApps: IDeleteContainerAppWizardContext['containerApps'] | undefined;
            let managedEnvironmentId: string | undefined;
            let environmentDeleted = false;
            ext.branchDataProvider = { refresh: () => undefined } as unknown as typeof ext.branchDataProvider;
            ManagedEnvironmentItem.Get = async () => environment;
            ContainerAppItem.List = async () => [{ ...app, resourceGroup: 'group-1' }, { ...app, resourceGroup: 'group-2' }];
            DeleteAllContainerAppsStep.prototype.execute = async context => {
                containerApps = context.containerApps;
                managedEnvironmentId = context.managedEnvironmentId;
            };
            DeleteManagedEnvironmentStep.prototype.execute = async () => { environmentDeleted = true; };

            await deleteEnvironment(prompts);
            assert.deepStrictEqual(containerApps, [{ name: 'app', resourceGroup: 'group-1' }, { name: 'app', resourceGroup: 'group-2' }]);
            assert.strictEqual(managedEnvironmentId, environmentId);
            assert.strictEqual(environmentDeleted, true);
            assert.strictEqual(prompts.length, 1);
            assert.match(prompts[0], /delete 2 container app\(s\)/);
        });

        test('lists the apps of an environment when its id only differs in case', async () => {
            Object.assign(uiUtils, {
                listAllIterator: async () => [
                    { ...app, managedEnvironmentId: environmentId.toUpperCase() },
                    { ...app, name: 'other-environment', managedEnvironmentId: `${environmentId}-2` },
                    { ...app, name: 'no-environment', managedEnvironmentId: undefined },
                ],
            });

            const containerApps = await ContainerAppItem.List(await createTestActionContext(), subscription, environmentId);
            assert.deepStrictEqual(containerApps.map(ca => ca.name), ['app']);
        });

        test('says that a missing environment no longer exists and refreshes the tree', async () => {
            let deleted = false;
            let refreshCount = 0;
            ext.branchDataProvider = { refresh: () => { refreshCount += 1; } } as unknown as typeof ext.branchDataProvider;
            ManagedEnvironmentItem.Get = async () => { throw new RestError('Not found.', { code: 'ResourceNotFound', statusCode: 404 }); };
            ContainerAppItem.List = async () => [];
            DeleteManagedEnvironmentStep.prototype.execute = async () => { deleted = true; };

            await assert.rejects(deleteEnvironment([]), { message: 'Container apps environment "environment" no longer exists.' });
            assert.strictEqual(deleted, false);
            assert.strictEqual(activityCount, 0);
            assert.strictEqual(refreshCount, 1);
        });
    });
});
