import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTestSchema, type TestSchema } from '../testing/database';
import { createDatabase } from './database';
import { createLogger } from './logger';
import { migrateToLatest } from './migrations';

const silentLogger = createLogger('silent');

// Migration factice : note son passage dans `calls`, puis crée la table `table`.
function tableMigration(table: string, calls: string[]): Migration {
    return {
        async up(db) {
            calls.push(table);
            await db.schema.createTable(table).addColumn('id', 'integer').execute();
        },
    };
}

// Migration factice qui échoue dans PostgreSQL : la table lue n'existe pas.
function brokenMigration(calls: string[]): Migration {
    return {
        async up(db) {
            calls.push('broken');
            await sql`select * from missing_table`.execute(db);
        },
    };
}

async function tableExists(db: Kysely<unknown>, table: string): Promise<boolean> {
    const result = await sql<{ found: string | null }>`
        select to_regclass(${table})::text as found
    `.execute(db);
    return result.rows[0]?.found != null;
}

// Chaque test travaille dans un schéma vierge (jalon 013, D14), comme sur une base vide.
describe('migrateToLatest', () => {
    let schema: TestSchema;
    let db: Kysely<unknown>;
    let calls: string[];

    beforeEach(async () => {
        schema = await createTestSchema();
        db = createDatabase(schema.url, silentLogger);
        calls = [];
    });

    afterEach(async () => {
        await db.destroy();
        await schema.drop();
    });

    it('applique les migrations dans l’ordre de leurs noms, quel que soit l’ordre de la liste', async () => {
        const report = await migrateToLatest(db, {
            '0002-second': tableMigration('second', calls),
            '0001-first': tableMigration('first', calls),
        });

        expect(report).toEqual({
            applied: ['0001-first', '0002-second'],
            ahead: [],
        });
        expect(calls).toEqual(['first', 'second']);
        expect(await tableExists(db, 'first')).toBe(true);
        expect(await tableExists(db, 'second')).toBe(true);
    });

    it('ne refait rien au second appel', async () => {
        const migrations = { '0001-first': tableMigration('first', calls) };
        await migrateToLatest(db, migrations);

        const report = await migrateToLatest(db, migrations);

        expect(report).toEqual({ applied: [], ahead: [] });
        expect(calls).toEqual(['first']);
    });

    it('applique seulement les migrations ajoutées depuis le dernier appel', async () => {
        await migrateToLatest(db, { '0001-first': tableMigration('first', calls) });

        const report = await migrateToLatest(db, {
            '0001-first': tableMigration('first', calls),
            '0002-second': tableMigration('second', calls),
        });

        expect(report.applied).toEqual(['0002-second']);
        expect(calls).toEqual(['first', 'second']);
    });

    describe('migration qui échoue', () => {
        const migrations = (calls: string[]) => ({
            '0001-first': tableMigration('first', calls),
            '0002-broken': brokenMigration(calls),
            '0003-third': tableMigration('third', calls),
        });

        it('lève une erreur qui la nomme, avec l’erreur de PostgreSQL en cause', async () => {
            const error: unknown = await migrateToLatest(db, migrations(calls)).catch(
                (caught: unknown) => caught,
            );

            expect(error).toBeInstanceOf(Error);
            expect((error as Error).message).toContain('0002-broken');
            expect(((error as Error).cause as Error).message).toContain('missing_table');
        });

        // Toutes les migrations d'un appel partagent une transaction : le schéma reste à sa
        // version d'avant, celle que connaît le code déployé jusque-là.
        it('n’applique pas les suivantes et annule les précédentes du même appel', async () => {
            await expect(migrateToLatest(db, migrations(calls))).rejects.toThrow();

            expect(calls).toEqual(['first', 'broken']);
            expect(await tableExists(db, 'first')).toBe(false);
            // 0001-first n'est pas non plus marquée comme appliquée : un nouvel appel la rejoue.
            const report = await migrateToLatest(db, {
                '0001-first': tableMigration('first', []),
            });
            expect(report.applied).toEqual(['0001-first']);
        });
    });

    // Deux instances qui démarrent ensemble : le verrou les fait passer l'une après l'autre
    // (jalon 013, D4). La pause dans la migration ouvre la fenêtre où, sans verrou, les
    // deux la verraient en attente.
    it('n’applique qu’une fois quand deux appels sont concurrents', async () => {
        const slow: Migration = {
            async up(db) {
                calls.push('slow');
                await sql`select pg_sleep(0.2)`.execute(db);
                await db.schema.createTable('slow').addColumn('id', 'integer').execute();
            },
        };
        const other = createDatabase(schema.url, silentLogger);
        try {
            const reports = await Promise.all([
                migrateToLatest(db, { '0001-slow': slow }),
                migrateToLatest(other, { '0001-slow': slow }),
            ]);

            expect(reports.flatMap((report) => report.applied)).toEqual(['0001-slow']);
            expect(calls).toEqual(['slow']);
        } finally {
            await other.destroy();
        }
    });

    // La table de suivi est propre à chaque schéma : celle d'un autre schéma de la base ne dit
    // rien des migrations du schéma courant.
    it('suit les migrations du schéma courant, même quand un autre schéma de la base a les siennes', async () => {
        const neighbour = await createTestSchema();
        const neighbourDb = createDatabase(neighbour.url, silentLogger);
        try {
            await migrateToLatest(neighbourDb, {
                '0001-first': tableMigration('first', []),
            });

            const report = await migrateToLatest(db, {
                '0001-first': tableMigration('first', calls),
            });

            expect(report.applied).toEqual(['0001-first']);
            expect(await tableExists(db, 'first')).toBe(true);
        } finally {
            await neighbourDb.destroy();
            await neighbour.drop();
        }
    });

    describe('base en avance sur le code', () => {
        // Rollback de Render (jalon 013, D4) : l'ancienne version démarre sur le schéma de la
        // nouvelle, qui a exécuté des migrations qu'elle ne connaît pas.
        it('démarre sans rien appliquer et rend les migrations postérieures inconnues du code', async () => {
            await migrateToLatest(db, {
                '0001-first': tableMigration('first', []),
                '0002-second': tableMigration('second', []),
            });

            const report = await migrateToLatest(db, {
                '0001-first': tableMigration('first', calls),
            });

            expect(report).toEqual({ applied: [], ahead: ['0002-second'] });
            expect(calls).toEqual([]);
        });

        // Une migration exécutée, inconnue du code, mais antérieure à l'une des siennes : ce
        // n'est pas un rollback mais une incohérence (migration renommée ou retirée).
        it('refuse une migration exécutée inconnue du code et antérieure à l’une des siennes', async () => {
            await migrateToLatest(db, {
                '0001-first': tableMigration('first', []),
                '0002-second': tableMigration('second', []),
            });

            await expect(
                migrateToLatest(db, {
                    '0001-first': tableMigration('first', calls),
                    '0003-third': tableMigration('third', calls),
                }),
            ).rejects.toThrow(/Migrations impossibles/);
            expect(calls).toEqual([]);
            expect(await tableExists(db, 'third')).toBe(false);
        });

        // Une migration du code en attente sur une base en avance : les deux versions ont
        // divergé, aucune ne correspond au schéma.
        it('refuse une migration du code en attente sur une base en avance', async () => {
            await migrateToLatest(db, {
                '0001-first': tableMigration('first', []),
                '0003-third': tableMigration('third', []),
            });

            await expect(
                migrateToLatest(db, {
                    '0001-first': tableMigration('first', calls),
                    '0002-second': tableMigration('second', calls),
                }),
            ).rejects.toThrow(/Migrations impossibles/);
            expect(calls).toEqual([]);
        });
    });

    // Une migration ajoutée avec un numéro inférieur à une migration déjà appliquée (branches
    // fusionnées dans le désordre) : l'appliquer après coup changerait l'ordre prévu.
    it('refuse une migration en attente antérieure à une migration déjà exécutée', async () => {
        await migrateToLatest(db, {
            '0001-first': tableMigration('first', []),
            '0003-third': tableMigration('third', []),
        });

        await expect(
            migrateToLatest(db, {
                '0001-first': tableMigration('first', calls),
                '0002-second': tableMigration('second', calls),
                '0003-third': tableMigration('third', calls),
            }),
        ).rejects.toThrow(/Migrations impossibles/);
        expect(calls).toEqual([]);
        expect(await tableExists(db, 'second')).toBe(false);
    });
});
