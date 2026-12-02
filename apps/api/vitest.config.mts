import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        environment: 'node',
        include: ['src/**/*.test.ts'],
        // Schéma jetable de la suite dans la base des tests (jalon 013, D14).
        globalSetup: ['./vitest.globalSetup.ts'],
        coverage: {
            provider: 'v8',
            include: ['src/**'],
            exclude: ['src/testing/**', '**/*.test.ts'],
        },
    },
});
