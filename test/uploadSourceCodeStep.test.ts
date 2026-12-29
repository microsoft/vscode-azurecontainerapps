/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ContainerRegistryManagementClient, type Registry } from '@azure/arm-containerregistry';
import { Environment } from '@azure/ms-rest-azure-env';
import * as assert from 'assert';
import * as fs from 'fs/promises';
import { createServer, type Server } from 'http';
import { type AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import * as tar from 'tar';
import { Uri, type WorkspaceFolder } from 'vscode';
import { type BuildImageInAzureImageSourceContext } from '../src/commands/image/imageSource/buildImageInAzure/BuildImageInAzureImageSourceContext';
import { TarFileStep } from '../src/commands/image/imageSource/buildImageInAzure/TarFileStep';
import { UploadSourceCodeStep } from '../src/commands/image/imageSource/buildImageInAzure/UploadSourceCodeStep';

const platformDockerfile: string = 'FROM --platform=linux/amd64 node:22\nCOPY . .\n';
const cleanedDockerfile: string = 'FROM node:22\nCOPY . .\n';

suite('UploadSourceCodeStep', () => {
    const tempDirVariables: string[] = ['TMPDIR', 'TEMP', 'TMP'];
    const originalEnv = { ...process.env };
    const credentials = { getToken: async () => ({ token: '', expiresOnTimestamp: 0 }) };

    // The step creates its own clients, so point the upload at a local server
    const registriesPrototype = Object.getPrototypeOf(new ContainerRegistryManagementClient(credentials, 'subscription').registries) as ContainerRegistryManagementClient['registries'];
    const originalGetUploadUrl = registriesPrototype.getBuildSourceUploadUrl;

    let testDir: string;
    let workspaceDir: string;
    let systemTempDir: string;
    let uploadedDir: string;
    let server: Server;
    let uploadStatus: number;

    setup(async () => {
        testDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aca-test-'));
        workspaceDir = path.join(testDir, 'workspace');
        systemTempDir = path.join(testDir, 'temp');
        uploadedDir = path.join(testDir, 'uploaded');
        uploadStatus = 201;
        await Promise.all([workspaceDir, systemTempDir, uploadedDir].map(dir => fs.mkdir(dir)));
        tempDirVariables.forEach(name => process.env[name] = systemTempDir);

        server = createServer((request, response) => {
            const chunks: Buffer[] = [];
            request.on('data', (chunk: Buffer) => chunks.push(chunk));
            request.on('end', () => void fs.writeFile(path.join(testDir, 'uploaded.tar.gz'), Buffer.concat(chunks)).then(() => response.writeHead(uploadStatus).end()));
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const port: number = (server.address() as AddressInfo).port;
        registriesPrototype.getBuildSourceUploadUrl = async () => ({ uploadUrl: `http://127.0.0.1:${port}/container/blob`, relativePath: 'source/location' });
    });

    teardown(async () => {
        registriesPrototype.getBuildSourceUploadUrl = originalGetUploadUrl;
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        for (const name of tempDirVariables) {
            if (originalEnv[name] === undefined) {
                delete process.env[name];
            } else {
                process.env[name] = originalEnv[name];
            }
        }
        await fs.rm(testDir, { recursive: true, force: true });
    });

    async function writeWorkspaceFile(relativePath: string, content: string): Promise<void> {
        const filePath: string = path.join(workspaceDir, relativePath);
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        await fs.writeFile(filePath, content);
    }

    async function upload(srcPath: string, dockerfilePath: string): Promise<BuildImageInAzureImageSourceContext> {
        const uri: Uri = Uri.file(workspaceDir);
        const context = {
            telemetry: { properties: {}, measurements: {} },
            credentials,
            createCredentialsForScopes: async () => credentials,
            subscriptionId: 'subscription',
            environment: Environment.AzureCloud,
            rootFolder: { uri, name: 'workspace', index: 0 } satisfies WorkspaceFolder,
            srcPath: path.join(uri.fsPath, srcPath),
            dockerfilePath: path.join(uri.fsPath, dockerfilePath),
            registry: {
                name: 'registry',
                id: '/subscriptions/subscription/resourceGroups/group/providers/Microsoft.ContainerRegistry/registries/registry',
            } as Registry,
        } as unknown as BuildImageInAzureImageSourceContext;

        await new TarFileStep().execute(context);
        await new UploadSourceCodeStep().execute(context, { report: () => undefined });
        await tar.x({ file: path.join(testDir, 'uploaded.tar.gz'), cwd: uploadedDir });
        return context;
    }

    for (const dockerfile of [platformDockerfile, cleanedDockerfile]) {
        const suffix: string = dockerfile === platformDockerfile ? 'with a platform flag' : 'without a platform flag';

        test(`requires the Dockerfile to be in the source directory ${suffix}`, async () => {
            await writeWorkspaceFile('app/src/index.js', '');
            await writeWorkspaceFile('other/Dockerfile', dockerfile);
            const filesBefore: string[] = await fs.readdir(testDir, { recursive: true });

            await assert.rejects(upload('app/src', 'other/Dockerfile'), /The Dockerfile must be inside the source directory/);

            assert.deepStrictEqual((await fs.readdir(testDir, { recursive: true })).sort(), filesBefore.sort());
        });

        test(`uploads a nested Dockerfile ${suffix}`, async () => {
            await writeWorkspaceFile('app/index.js', 'content');
            await writeWorkspaceFile('app/docker/Dockerfile', dockerfile);

            const context = await upload('app', 'app/docker/Dockerfile');

            assert.strictEqual(context.uploadedSourceLocation, 'source/location');
            assert.strictEqual(await fs.readFile(path.join(uploadedDir, 'docker/Dockerfile'), 'utf8'), cleanedDockerfile);
            assert.strictEqual(await fs.readFile(path.join(uploadedDir, 'index.js'), 'utf8'), 'content');
            assert.strictEqual(await fs.readFile(path.join(workspaceDir, 'app/docker/Dockerfile'), 'utf8'), dockerfile);
            assert.deepStrictEqual(await fs.readdir(systemTempDir), []);
        });
    }

    test('accepts a directory name that starts with two dots', async () => {
        await writeWorkspaceFile('app/..docker/Dockerfile', platformDockerfile);
        await upload('app', 'app/..docker/Dockerfile');
        assert.strictEqual(await fs.readFile(path.join(uploadedDir, '..docker/Dockerfile'), 'utf8'), cleanedDockerfile);
    });

    test('removes temp files and keeps the original error when the upload fails', async () => {
        await writeWorkspaceFile('Dockerfile', platformDockerfile);
        uploadStatus = 403;
        await assert.rejects(upload('.', 'Dockerfile'), { statusCode: 403 });
        assert.deepStrictEqual(await fs.readdir(systemTempDir), []);
    });
});
