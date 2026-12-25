/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.md in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { KnownActiveRevisionsMode } from '@azure/arm-appcontainers';
import { RestError } from '@azure/core-rest-pipeline';
import { Environment } from '@azure/ms-rest-azure-env';
import { createTestActionContext, parseError, TreeElementStateManager, type IActionContext } from '@microsoft/vscode-azext-utils';
import { type AzureSubscription } from '@microsoft/vscode-azureresources-api';
import * as assert from 'assert';
import { createServer, type Server, type ServerResponse } from 'http';
import { type AddressInfo } from 'net';
import { DeleteAllContainerAppsStep } from '../src/commands/deleteContainerApp/DeleteAllContainerAppsStep';
import { type IDeleteContainerAppWizardContext } from '../src/commands/deleteContainerApp/IDeleteContainerAppWizardContext';
import { DeleteManagedEnvironmentStep } from '../src/commands/deleteManagedEnvironment/DeleteManagedEnvironmentStep';
import { type IDeleteManagedEnvironmentContext } from '../src/commands/deleteManagedEnvironment/IDeleteManagedEnvironmentContext';
import { ext } from '../src/extensionVariables';
import { ContainerAppItem, type ContainerAppModel } from '../src/tree/ContainerAppItem';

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

        suiteSetup(async function (this: Mocha.Context): Promise<void> {
            // The clients load the SDK on first use, which can take longer than the timeout of a single test
            this.timeout(60 * 1000);
            await import('@azure/arm-appcontainers');

            server = createServer((request, response) => respond(response, request.method, getEndpoint()));
            await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        });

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
                    const context = { ...await createContext(), containerAppNames: 'app' } as unknown as IDeleteContainerAppWizardContext;
                    await new DeleteAllContainerAppsStep().execute(context, { report: () => undefined });
                },
            },
            {
                name: 'environment',
                deletedLog: 'Deleted container apps environment "environment".',
                execute: async () => {
                    const context = { ...await createContext(), managedEnvironmentName: 'environment', containerAppNames: [] } as unknown as IDeleteManagedEnvironmentContext;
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
    });

    suite('container app item', () => {
        const environmentId = '/subscriptions/subscription/resourceGroups/resource-group/providers/Microsoft.App/managedEnvironments/environment';
        const appId = '/subscriptions/subscription/resourceGroups/resource-group/providers/Microsoft.App/containerApps/app';
        const originalGet = ContainerAppItem.Get;
        const originalExecute = DeleteAllContainerAppsStep.prototype.execute;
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
            DeleteAllContainerAppsStep.prototype.execute = originalExecute;
            ext.state.dispose();
            ext.state = originalState;
            ext.rgApiV2 = originalRgApi;
        });

        async function deleteApp(): Promise<void> {
            const context: IActionContext & { suppressPrompt?: boolean } = await createTestActionContext();
            context.suppressPrompt = true;
            await new ContainerAppItem(subscription, app).delete(context);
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
    });
});
