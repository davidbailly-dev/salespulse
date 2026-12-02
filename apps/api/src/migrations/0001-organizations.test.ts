import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDatabase } from '../server/database';
import { createLogger } from '../server/logger';
import { migrateToLatest } from '../server/migrations';
import { createTestSchema, type TestSchema } from '../testing/database';
import { migrations } from './index';

const silentLogger = createLogger('silent');

type OrganizationRow = {
    id: string;
    name: string;
    timezone: string;
    created_at: Date;
};

const ORGANIZATION: OrganizationRow = {
    id: '01930c2a-7b4e-7c3d-9a1f-2b3c4d5e6f70',
    name: 'Forge du Nord',
    timezone: 'Europe/Paris',
    created_at: new Date('2026-12-02T09:30:00.000Z'),
};

// Code SQLSTATE de l'erreur levée par PostgreSQL.
async function sqlStateOf(promise: Promise<unknown>): Promise<string | undefined> {
    const error: unknown = await promise.then(
        () => undefined,
        (caught: unknown) => caught,
    );
    return (error as { code?: string } | undefined)?.code;
}

// La migration s'applique sur un schéma vierge (jalon 013, D14), comme sur la base de
// production à son premier démarrage.
describe('0001-organizations', () => {
    let schema: TestSchema;
    let db: Kysely<{ organizations: OrganizationRow }>;

    beforeAll(async () => {
        schema = await createTestSchema();
        db = createDatabase(schema.url, silentLogger);
    });

    afterAll(async () => {
        await db.destroy();
        await schema.drop();
    });

    it('est déclarée dans la liste des migrations et s’applique sur un schéma vierge', async () => {
        const report = await migrateToLatest(db, migrations);

        expect(report.applied).toContain('0001-organizations');
    });

    // Conventions du schéma (jalon 013, D12) : identifiant uuid sans valeur par défaut, fourni
    // par l'application (D10), instant en timestamptz.
    it('crée la table organizations, toutes colonnes obligatoires et sans valeur par défaut', async () => {
        const columns = await sql<{
            column_name: string;
            data_type: string;
            is_nullable: string;
            column_default: string | null;
        }>`
            select column_name, data_type, is_nullable, column_default
            from information_schema.columns
            where table_schema = current_schema() and table_name = 'organizations'
            order by ordinal_position
        `.execute(db);

        expect(columns.rows).toEqual([
            { column_name: 'id', data_type: 'uuid', is_nullable: 'NO', column_default: null },
            { column_name: 'name', data_type: 'text', is_nullable: 'NO', column_default: null },
            { column_name: 'timezone', data_type: 'text', is_nullable: 'NO', column_default: null },
            {
                column_name: 'created_at',
                data_type: 'timestamp with time zone',
                is_nullable: 'NO',
                column_default: null,
            },
        ]);
    });

    // Chaque écriture dans une transaction annulée (jalon 013, D8) : les tests restent
    // indépendants de leur ordre.
    async function inRolledBackTransaction(
        work: (trx: Kysely<{ organizations: OrganizationRow }>) => Promise<void>,
    ): Promise<void> {
        const rollback = new Error('rollback');
        await db
            .transaction()
            .execute(async (trx) => {
                await work(trx);
                throw rollback;
            })
            .catch((error: unknown) => {
                if (error !== rollback) {
                    throw error;
                }
            });
    }

    it('enregistre une organisation et la relit telle quelle', async () => {
        await inRolledBackTransaction(async (trx) => {
            await trx.insertInto('organizations').values(ORGANIZATION).execute();

            const rows = await trx.selectFrom('organizations').selectAll().execute();

            expect(rows).toEqual([ORGANIZATION]);
        });
    });

    it('refuse deux organisations de même identifiant', async () => {
        await inRolledBackTransaction(async (trx) => {
            await trx.insertInto('organizations').values(ORGANIZATION).execute();

            // unique_violation
            expect(
                await sqlStateOf(
                    trx
                        .insertInto('organizations')
                        .values({ ...ORGANIZATION, name: 'Autre' })
                        .execute(),
                ),
            ).toBe('23505');
        });
    });

    it('refuse une organisation au nom vide', async () => {
        await inRolledBackTransaction(async (trx) => {
            // check_violation
            expect(
                await sqlStateOf(
                    trx
                        .insertInto('organizations')
                        .values({ ...ORGANIZATION, name: '' })
                        .execute(),
                ),
            ).toBe('23514');
        });
    });
});
