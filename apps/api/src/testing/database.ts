// Base des tests de apps/api (jalon 013, D14) : déclarée dans compose.yaml en local et par le
// service PostgreSQL du CI, jamais créée par le code.
const DEFAULT_TEST_DATABASE_URL = 'postgres://salespulse:salespulse@127.0.0.1:5432/salespulse_test';

// URL de la base des tests : TEST_DATABASE_URL, sinon la base Docker locale (`npm run db:up`).
export function testDatabaseUrl(): string {
    return process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL;
}
