import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import type { TestProject } from 'vitest/node';

/** A server of the tests: its name, its origin (`http://localhost:<port>`), whether it serves its routes on the socket. */
export interface ITestServer {
    name: 'nestjs' | 'rust' | 'php';
    origin: string;
    socket: boolean;
}

declare module 'vitest' {
    export interface ProvidedContext {
        /** The servers the tests run against, each one in turn. */
        servers: ITestServer[];
    }
}

/** The port a server writes once it listens (`READY <port>`), read on its standard output. */
function portOf(server: ChildProcess, name: string): Promise<number> {
    return new Promise<number>((resolve, reject) => {
        let output = '';

        server.stdout?.on('data', (chunk: Buffer) => {
            output += chunk.toString();
            const ready = /READY (\d+)/.exec(output);

            if (ready !== null) {
                resolve(Number(ready[1]));
            }
        });
        server.on('exit', (code: number | null) => {
            reject(new Error(`The ${name} server of the tests exited (${code})`));
        });
    });
}

/** A free port of the machine, for a server that cannot take one itself (`php -S`). */
function freePort(): Promise<number> {
    return new Promise<number>((resolve, reject) => {
        const probe = createServer();

        probe.on('error', reject);
        probe.listen(0, 'localhost', () => {
            const port = (probe.address() as AddressInfo).port;

            probe.close(() => {
                resolve(port);
            });
        });
    });
}

/** The origin once it answers: `php -S` says nothing on its standard output when it listens. */
function answering(origin: string, attempts: number): Promise<void> {
    return fetch(`${origin}/api/auth/refreshes`)
        .then(() => undefined)
        .catch((error: unknown) => {
            if (attempts <= 0) {
                throw error;
            }
            return new Promise<void>((resolve) => {
                setTimeout(resolve, 100);
            }).then(() => answering(origin, attempts - 1));
        });
}

/** The NestJS server (`test/server`), compiled — its decorators need the metadata of TypeScript. */
function startNestjs(processes: ChildProcess[]): Promise<ITestServer> {
    execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'test/server/tsconfig.json'], { stdio: 'inherit' });
    const server = spawn(process.execPath, ['.tmp/test-server/main.js'], { stdio: ['ignore', 'pipe', 'inherit'] });
    processes.push(server);

    return portOf(server, 'nestjs').then((port) => {
        return { name: 'nestjs', origin: `http://localhost:${port}`, socket: true };
    });
}

/** The Rust server (`test/server-rust`), built by cargo on axum-socketio-rest. */
function startRust(processes: ChildProcess[]): Promise<ITestServer> {
    execFileSync('cargo', ['build', '--manifest-path', 'test/server-rust/Cargo.toml', '--target-dir', '.tmp/rust-target'], { stdio: 'inherit' });
    const server = spawn('.tmp/rust-target/debug/aurelia-api-test-server', [], { stdio: ['ignore', 'pipe', 'inherit'] });
    processes.push(server);

    return portOf(server, 'rust').then((port) => {
        return { name: 'rust', origin: `http://localhost:${port}`, socket: true };
    });
}

/** The PHP server (`test/server-php`), under the built-in server of PHP, its state starting empty. */
function startPhp(processes: ChildProcess[]): Promise<ITestServer> {
    rmSync('.tmp/php-server-state.json', { force: true });

    return freePort().then((port) => {
        const origin = `http://localhost:${port}`;
        const server = spawn('php', ['-S', `localhost:${port}`, 'test/server-php/router.php'], { stdio: 'ignore' });
        processes.push(server);

        return answering(origin, 50).then(() => {
            return { name: 'php', origin, socket: false } as ITestServer;
        });
    });
}

/**
 * The servers of the tests — NestJS and Rust (REST and Socket.IO), PHP (REST) — started before the tests, each in its
 * own process; their origins are provided to the tests (`inject('servers')`), they stop after them.
 */
export default function setup(project: TestProject): Promise<() => void> {
    const processes: ChildProcess[] = [];

    return startNestjs(processes)
        .then((nestjs) => {
            return startRust(processes).then((rust) => [nestjs, rust]);
        })
        .then((servers) => {
            return startPhp(processes).then((php) => [...servers, php]);
        })
        .then((servers) => {
            project.provide('servers', servers);

            return () => {
                for (const server of processes) {
                    server.kill();
                }
            };
        });
}
