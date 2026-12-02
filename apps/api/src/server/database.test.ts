import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';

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

    // Base qui accepte la connexion TCP puis ne répond jamais (pare-feu, hôte bloqué) : sans
    // délai, pg attendrait sans fin, et le serveur resterait bloqué au démarrage sans le dire.
    describe('délai de connexion', () => {
        let silentServer: Server;
        let sockets: Socket[];
        let url: string;

        beforeAll(async () => {
            sockets = [];
            silentServer = createServer((socket) => {
                sockets.push(socket);
            });
            await new Promise<void>((resolve) => silentServer.listen(0, '127.0.0.1', resolve));
            const { port } = silentServer.address() as AddressInfo;
            url = `postgres://salespulse:salespulse@127.0.0.1:${port}/salespulse`;
        });

        afterAll(async () => {
            for (const socket of sockets) {
                socket.destroy();
            }
            await new Promise((resolve) => silentServer.close(resolve));
        });

        it('abandonne une connexion sans réponse au bout de 10 secondes', async () => {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            const other = createDatabase(url, silentLogger);
            try {
                const outcome = selectValue(other, '1').then(
                    () => 'réponse',
                    (error: unknown) => (error as Error).message,
                );
                let settled: string | undefined;
                void outcome.then((value) => (settled = value));

                // Attente de la connexion par de vrais tours de boucle : vi.waitFor avancerait
                // l'horloge simulée, et fausserait le compte des 10 secondes.
                while (sockets.length === 0) {
                    await new Promise((resolve) => setImmediate(resolve));
                }
                await vi.advanceTimersByTimeAsync(9_999);
                expect(settled).toBeUndefined();

                await vi.advanceTimersByTimeAsync(1);
                // setImmediate n'est pas simulé : un vrai tour de la boucle d'événements laisse
                // l'erreur remonter du pool jusqu'à la requête.
                await new Promise((resolve) => setImmediate(resolve));
                expect(settled).toEqual(expect.stringMatching(/timeout/i));
            } finally {
                vi.useRealTimers();
                // Fermer le pool attend la fin des connexions en cours : celle-ci ne finirait
                // jamais sans délai, d'où la coupure côté serveur d'abord.
                for (const socket of sockets) {
                    socket.destroy();
                }
                await other.destroy();
            }
        });
    });

    // Ligne attendue quand PostgreSQL coupe une connexion : le code et le message de PostgreSQL
    // seulement. pg attache parfois le client à l'erreur (`error.client`), que la ligne ne doit
    // pas recopier (hôte, utilisateur, base, configuration).
    const lostConnectionLine = {
        level: 50,
        msg: 'Connexion à PostgreSQL perdue',
        // admin_shutdown : connexion coupée par pg_terminate_backend
        code: '57P01',
        reason: 'terminating connection due to administrator command',
    };

    function stable(line: Record<string, unknown> | undefined): Record<string, unknown> {
        return Object.fromEntries(
            Object.entries(line ?? {}).filter(([key]) => !['time', 'pid', 'hostname'].includes(key)),
        );
    }

    // Sans écouteur, l'événement `error` émis pour une connexion coupée (redémarrage de la base,
    // réseau, mise en veille côté Neon) arrêterait le processus.
    describe('connexion coupée par PostgreSQL', () => {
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
                expect(stable(lines[0])).toEqual(lostConnectionLine);
                expect(await selectValue(other, '1')).toBe(1);
            } finally {
                await killer.destroy();
                await other.destroy();
            }
        });

        // Connexion prêtée, dans une transaction entre deux requêtes (migrations, repositories) :
        // pg-pool retire son écouteur le temps du prêt, et Kysely n'en pose aucun.
        it('journalise la perte d’une connexion prêtée, rejette sa transaction sans arrêter le processus, puis se reconnecte', async () => {
            const { destination, lines } = captureLogs();
            const other = createDatabase(testDatabaseUrl(), createLogger('info', destination));
            const killer = createDatabase(testDatabaseUrl(), silentLogger);
            try {
                const transaction = other.transaction().execute(async (trx) => {
                    const pid = await selectValue(trx, 'pg_backend_pid()');
                    await selectValue(killer, `pg_terminate_backend(${Number(pid)})`);
                    await vi.waitFor(() => {
                        expect(lines).toHaveLength(1);
                    });
                });

                await expect(transaction).rejects.toThrow();
                expect(lines.map(stable)).toEqual([lostConnectionLine]);
                expect(await selectValue(other, '1')).toBe(1);
            } finally {
                await killer.destroy();
                await other.destroy();
            }
        });
    });
});
