import type { TestProject } from 'vitest/node';

import { migrations } from './src/migrations';
import { createDatabase } from './src/server/database';
import { createLogger } from './src/server/logger';
import { migrateToLatest } from './src/server/migrations';
import { createTestSchema } from './src/testing/database';

// Schéma de la suite (jalon 013, D14) : créé une fois avant tous les tests dans la base de
// TEST_DATABASE_URL, migré, fourni aux tests par `inject('testDatabaseUrl')`, supprimé à la fin.
// Sans serveur joignable, la suite échoue ici, avec la commande à lancer (D8) : jamais de test
// sauté.
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
    const schema = await createTestSchema();
    const db = createDatabase(schema.url, createLogger('silent'));
    try {
        await migrateToLatest(db, migrations);
    } catch (error) {
        // Migration en cours d'écriture qui échoue : le schéma ne reste pas dans la base.
        await db.destroy();
        await schema.drop();
        throw error;
    }
    await db.destroy();
    project.provide('testDatabaseUrl', schema.url);
    return () => schema.drop();
}

declare module 'vitest' {
    export interface ProvidedContext {
        // URL de la base des tests dont les connexions travaillent dans le schéma de la suite.
        testDatabaseUrl: string;
    }
}
