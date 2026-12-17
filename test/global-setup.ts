import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
    export interface ProvidedContext {
        /** The origin of the server of the tests: `http://localhost:<port>`. */
        server: string;
    }
}

/** The port the server writes once it listens (`READY <port>`), read on its standard output. */
function portOf(server: ChildProcess): Promise<number> {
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
            reject(new Error(`The server of the tests exited (${code})`));
        });
    });
}

/**
 * The server of the tests, compiled (`test/server`, its decorators need the metadata of TypeScript) and started before
 * the tests, in its own process; its origin is provided to the tests (`inject('server')`), it stops after them.
 */
export default function setup(project: TestProject): Promise<() => void> {
    execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'test/server/tsconfig.json'], { stdio: 'inherit' });
    const server = spawn(process.execPath, ['.tmp/test-server/main.js'], { stdio: ['ignore', 'pipe', 'inherit'] });

    return portOf(server).then((port) => {
        project.provide('server', `http://localhost:${port}`);

        return () => {
            server.kill();
        };
    });
}
