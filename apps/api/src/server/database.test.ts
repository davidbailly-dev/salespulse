import { sql, type Kysely } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { testDatabaseUrl } from '../testing/database';
import { captureLogs } from '../testing/logCapture';
import { createDatabase } from './database';
import { createLogger } from './logger';

const silentLogger = createLogger('silent');

// Lit une seule valeur, calculée par PostgreSQL : les conversions se vérifient sans table.
async function selectValue(db: Kysely<unknown>, expression: string): Promise<unknown> {
    const result = await sql<{ value: unknown }>`select ${sql.raw(expression)} as value`.execute(db);
    return result.rows[0]?.value;
}

describe('createDatabase', () => {
    let db: Kysely<unknown>;

    beforeAll(() => {
        db = createDatabase(testDatabaseUrl(), silentLogger);
    });

    afterAll(async () => {
        await db.destroy();
    });

    it('exécute une requête sur la base de l’URL', async () => {
        // Nom lu dans l'URL : salespulse_test en local, la base du service dans le CI.
        const database = new URL(testDatabaseUrl()).pathname.slice(1);

        expect(await selectValue(db, 'current_database()')).toBe(database);
    });

    describe('date : chaîne AAAA-MM-JJ, jamais une Date (jalon 013, D7)', () => {
        it.each(['2026-03-29', '2024-02-29', '2025-12-31', '2026-01-01'])(
            'lit %s tel quel',
            async (day) => {
                expect(await selectValue(db, `'${day}'::date`)).toBe(day);
            },
        );
    });

    describe('timestamptz : Date du même instant (jalon 013, D7)', () => {
        it('lit l’instant, quel que soit le fuseau de la session', async () => {
            const instant = new Date('2026-03-29T01:30:00.123Z');

            // Fuseau de session exotique (UTC+13:45 à cette date, heure d'été de Chatham) :
            // PostgreSQL y formate l'instant, la conversion doit retrouver le même.
            const value = await db.connection().execute(async (connection) => {
                await sql`set time zone 'Pacific/Chatham'`.execute(connection);
                return selectValue(connection, `'${instant.toISOString()}'::timestamptz`);
            });

            expect(value).toBeInstanceOf(Date);
            expect((value as Date).toISOString()).toBe(instant.toISOString());
        });
    });

    describe('int8 : number, refusé hors des entiers sûrs (jalon 013, D7)', () => {
        it.each([
            ['0', 0],
            ['9007199254740991', Number.MAX_SAFE_INTEGER],
            ['-9007199254740991', Number.MIN_SAFE_INTEGER],
        ])('lit %s en number', async (literal, expected) => {
            expect(await selectValue(db, `${literal}::int8`)).toBe(expected);
        });

        it('lit un count(*), de type int8, en number', async () => {
            expect(await selectValue(db, '(select count(*) from generate_series(1, 3))')).toBe(3);
        });

        it.each(['9007199254740992', '-9007199254740992'])(
            'refuse %s, hors des entiers sûrs, plutôt que de l’arrondir',
            async (literal) => {
                await expect(selectValue(db, `${literal}::int8`)).rejects.toThrow(
                    /entiers sûrs/,
                );
            },
        );
    });

    // Les conversions sont propres au pool : les parseurs globaux de pg, partagés par tout le
    // processus, gardent leur comportement d'origine (date en Date, int8 en chaîne).
    it('ne change pas les conversions globales de pg', () => {
        const { DATE, INT8 } = pg.types.builtins;

        expect(pg.types.getTypeParser(DATE)('2026-03-29')).toBeInstanceOf(Date);
        expect(pg.types.getTypeParser(INT8)('9007199254740993')).toBe('9007199254740993');
    });

    it('ferme son pool : plus aucune requête après destroy()', async () => {
        const other = createDatabase(testDatabaseUrl(), silentLogger);
        await selectValue(other, '1');

        await other.destroy();

        await expect(selectValue(other, '1')).rejects.toThrow();
    });

    // Sans écouteur, l'événement `error` que le pool émet pour une connexion inactive coupée
    // (redémarrage de la base, réseau, fin de connexion côté Neon) arrêterait le processus.
    it('journalise la perte d’une connexion inactive, sans arrêter le processus, puis se reconnecte', async () => {
        const { destination, lines } = captureLogs();
        const other = createDatabase(testDatabaseUrl(), createLogger('info', destination));
        const killer = createDatabase(testDatabaseUrl(), silentLogger);
        try {
            // La connexion qui lit son propre pid retourne ensuite, inactive, dans le pool.
            const pid = await selectValue(other, 'pg_backend_pid()');
            await selectValue(killer, `pg_terminate_backend(${Number(pid)})`);

            await vi.waitFor(() => {
                expect(lines).toHaveLength(1);
            });
            // Le code et le message de PostgreSQL seulement : pg-pool attache le client à
            // l'erreur (`error.client`), que la ligne ne doit pas recopier (hôte, utilisateur,
            // base, configuration).
            const line = Object.fromEntries(
                Object.entries(lines[0] ?? {}).filter(
                    ([key]) => !['time', 'pid', 'hostname'].includes(key),
                ),
            );
            expect(line).toEqual({
                level: 50,
                msg: 'Connexion inactive à PostgreSQL perdue',
                // admin_shutdown : connexion coupée par pg_terminate_backend
                code: '57P01',
                reason: 'terminating connection due to administrator command',
            });
            expect(await selectValue(other, '1')).toBe(1);
        } finally {
            await killer.destroy();
            await other.destroy();
        }
    });
});
