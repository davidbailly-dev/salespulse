import { randomUUID } from 'node:crypto';

import pg from 'pg';

// Base des tests de apps/api (jalon 013, D14) : déclarée dans compose.yaml en local et par le
// service PostgreSQL du CI, jamais créée par le code.
const DEFAULT_TEST_DATABASE_URL = 'postgres://salespulse:salespulse@127.0.0.1:5432/salespulse_test';

// URL de la base des tests : TEST_DATABASE_URL, sinon la base Docker locale (`npm run db:up`).
export function testDatabaseUrl(): string {
    return process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL;
}

export type TestSchema = {
    readonly name: string;
    // URL de la base des tests dont les connexions travaillent dans le schéma (search_path).
    readonly url: string;
    // Supprime le schéma et tout ce qu'il contient.
    drop(): Promise<void>;
};

// Exécute une instruction sur une connexion ouverte pour elle seule. Connexion impossible :
// erreur qui nomme l'hôte, le port et la commande à lancer, jamais l'URL, qui porte le mot de
// passe, ni l'erreur d'origine en cause.
async function execute(url: string, statement: string): Promise<void> {
    const client = new pg.Client({ connectionString: url });
    try {
        await client.connect();
    } catch (error) {
        const { hostname, port } = new URL(url);
        const code = (error as { code?: string }).code ?? 'erreur inconnue';
        throw new Error(
            `Base des tests injoignable sur ${hostname}:${port || '5432'} (${code}) : lancer ` +
                '`npm run db:up`, ou recréer le volume si la base salespulse_test manque ' +
                '(`docker compose down -v`, puis `npm run db:up`).',
        );
    }
    try {
        await client.query(statement);
    } finally {
        await client.end();
    }
}

// Schéma vierge au nom unique dans la base des tests (jalon 013, D14) : chaque exécution y
// travaille sans voir les autres, et s'y applique les migrations comme sur une base vide. Créer
// un schéma ne demande que d'être propriétaire de la base, pas le droit CREATEDB.
export async function createTestSchema(url: string = testDatabaseUrl()): Promise<TestSchema> {
    // Nom tiré au hasard, en minuscules hexadécimales : sûr à insérer tel quel dans le SQL.
    const name = `test_${randomUUID().replaceAll('-', '')}`;
    await execute(url, `create schema ${name}`);

    const schemaUrl = new URL(url);
    schemaUrl.searchParams.set('options', `-c search_path=${name}`);

    return {
        name,
        url: schemaUrl.toString(),
        drop: () => execute(url, `drop schema ${name} cascade`),
    };
}
