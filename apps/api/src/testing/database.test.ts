import { createServer, type AddressInfo, type Socket } from 'node:net';

import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';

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

    // Une URL que pg accepterait mais que l'analyse d'URL refuse : l'erreur d'origine porterait
    // l'URL entière, mot de passe compris, dans sa propriété `input`.
    it('URL invalide : la refuse en nommant la variable, sans recopier l’URL', async () => {
        const error = await createTestSchema(
            '//salespulse:s3cr3t@127.0.0.1:1/salespulse_test',
        ).then(
            () => {
                throw new Error('createTestSchema aurait dû échouer');
            },
            (rejection: unknown) => rejection as Error,
        );

        expect(error.message).toContain('TEST_DATABASE_URL');
        expect(error.message).not.toContain('s3cr3t');
        expect(JSON.stringify(error)).not.toContain('s3cr3t');
        expect(error.cause).toBeUndefined();
    });

    // Une URL qui porte déjà des options de session (celles de Neon, par exemple) les garde :
    // le search_path s'y ajoute.
    it('ajoute le search_path aux options de session de l’URL, sans les remplacer', async () => {
        const url = new URL(testDatabaseUrl());
        url.searchParams.set('options', '-c statement_timeout=5000');
        const schema = await createTestSchema(url.toString());
        const db = createDatabase(schema.url, silentLogger);
        try {
            const settings = await sql<{ schema: string; timeout: string }>`
                select current_schema() as schema, current_setting('statement_timeout') as timeout
            `.execute(db);

            expect(settings.rows).toEqual([{ schema: schema.name, timeout: '5s' }]);
        } finally {
            await db.destroy();
            await schema.drop();
        }
    });

    // Serveur qui accepte la connexion TCP puis ne répond jamais : sans délai, la suite resterait
    // bloquée dans le globalSetup au lieu de dire quoi faire (D8, D14).
    it('serveur muet : abandonne au bout de 10 secondes et dit de lancer npm run db:up', async () => {
        const sockets: Socket[] = [];
        const silentServer = createServer((socket) => {
            sockets.push(socket);
        });
        await new Promise<void>((resolve) => silentServer.listen(0, '127.0.0.1', resolve));
        const { port } = silentServer.address() as AddressInfo;
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            let settled: string | undefined;
            void createTestSchema(
                `postgres://salespulse:s3cr3t@127.0.0.1:${port}/salespulse_test`,
            ).then(
                () => (settled = 'schéma créé'),
                (error: unknown) => (settled = (error as Error).message),
            );
            // Vrais tours de boucle : vi.waitFor avancerait l'horloge simulée.
            while (sockets.length === 0) {
                await new Promise((resolve) => setImmediate(resolve));
            }

            await vi.advanceTimersByTimeAsync(10_000);
            await new Promise((resolve) => setImmediate(resolve));

            expect(settled).toEqual(expect.stringContaining('npm run db:up'));
            expect(settled).not.toContain('s3cr3t');
        } finally {
            vi.useRealTimers();
            for (const socket of sockets) {
                socket.destroy();
            }
            await new Promise((resolve) => silentServer.close(resolve));
        }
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
