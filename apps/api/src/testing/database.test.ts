import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { createDatabase } from '../server/database';
import { createLogger } from '../server/logger';
import { migrateToLatest } from '../server/migrations';
import { migrations } from '../migrations';
import { createTestSchema, testDatabaseUrl } from './database';

const silentLogger = createLogger('silent');

describe('createTestSchema', () => {
    // Connexion au schéma public de la base des tests, pour observer les schémas créés.
    let observer: Kysely<unknown>;

    beforeAll(() => {
        observer = createDatabase(testDatabaseUrl(), silentLogger);
    });

    afterAll(async () => {
        await observer.destroy();
    });

    async function schemaExists(name: string): Promise<boolean> {
        const result = await sql<{ found: boolean }>`
            select exists (select 1 from pg_namespace where nspname = ${name}) as found
        `.execute(observer);
        return result.rows[0]?.found ?? false;
    }

    it('crée un schéma au nom unique dans la base des tests, et drop() le supprime', async () => {
        const schema = await createTestSchema();

        expect(schema.name).toMatch(/^test_[0-9a-f]{32}$/);
        expect(await schemaExists(schema.name)).toBe(true);

        await schema.drop();

        expect(await schemaExists(schema.name)).toBe(false);
    });

    it('donne un nom différent à chaque schéma', async () => {
        const first = await createTestSchema();
        const second = await createTestSchema();
        try {
            expect(first.name).not.toBe(second.name);
        } finally {
            await first.drop();
            await second.drop();
        }
    });

    it('rend une URL dont les connexions travaillent dans le schéma, pas dans public', async () => {
        const schema = await createTestSchema();
        const db = createDatabase(schema.url, silentLogger);
        try {
            await sql`create table probe (id int)`.execute(db);

            const current = await sql<{ name: string }>`select current_schema() as name`.execute(
                db,
            );
            const tables = await sql<{ schema: string }>`
                select table_schema as schema from information_schema.tables
                where table_name = 'probe'
            `.execute(observer);

            expect(current.rows[0]?.name).toBe(schema.name);
            expect(tables.rows).toEqual([{ schema: schema.name }]);
        } finally {
            await db.destroy();
            await schema.drop();
        }
    });

    it('drop() supprime le schéma avec son contenu', async () => {
        const schema = await createTestSchema();
        const db = createDatabase(schema.url, silentLogger);
        await sql`create table probe (id int)`.execute(db);
        await db.destroy();

        await schema.drop();

        expect(await schemaExists(schema.name)).toBe(false);
    });

    it('serveur injoignable : dit de lancer npm run db:up, sans recopier l’URL', async () => {
        const unreachable = 'postgres://salespulse:s3cr3t@127.0.0.1:1/salespulse_test';

        const error = await createTestSchema(unreachable).then(
            () => {
                throw new Error('createTestSchema aurait dû échouer');
            },
            (rejection: unknown) => rejection as Error,
        );

        expect(error.message).toContain('npm run db:up');
        expect(error.message).toContain('127.0.0.1:1');
        expect(error.message).not.toContain('s3cr3t');
        expect(JSON.stringify(error)).not.toContain('s3cr3t');
    });
});

describe('schéma de la suite (vitest.globalSetup.ts)', () => {
    it('est fourni aux tests par inject, et ses connexions y travaillent', async () => {
        const url = inject('testDatabaseUrl');
        const db = createDatabase(url, silentLogger);
        try {
            const current = await sql<{ name: string }>`select current_schema() as name`.execute(
                db,
            );

            expect(current.rows[0]?.name).toMatch(/^test_[0-9a-f]{32}$/);
        } finally {
            await db.destroy();
        }
    });

    // Les tests des repositories y trouvent les tables (jalon 013, D14) : rien ne reste en
    // attente après le globalSetup.
    it('a reçu toutes les migrations', async () => {
        const db = createDatabase(inject('testDatabaseUrl'), silentLogger);
        try {
            const report = await migrateToLatest(db, migrations);

            expect(report).toEqual({ applied: [], ahead: [] });
            expect(Object.keys(migrations)).not.toHaveLength(0);
        } finally {
            await db.destroy();
        }
    });
});
