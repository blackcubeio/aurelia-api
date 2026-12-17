import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';

/**
 * The tests run IN A BROWSER (Chromium, by Playwright): the real fetch, the real cookies, sessionStorage, crypto.subtle,
 * socket.io-client — against real servers (NestJS, Rust, PHP, started by `test/global-setup.ts`). No mock.
 */
export default defineConfig({
    test: {
        include: ['test/**/*.spec.ts'],
        globalSetup: ['test/global-setup.ts'],
        browser: {
            enabled: true,
            provider: playwright(),
            headless: true,
            instances: [
                { browser: 'chromium' },
            ],
        },
    },
});
