import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTestSchema, type TestSchema } from '../testing/database';
import { captureLogs, type LogLine } from '../testing/logCapture';
import { createDatabase } from './database';
import { createLogger } from './logger';
import { migrateToLatest } from './migrations';
import { migrateOnStartup } from './startupMigrations';

const silentLogger = createLogger('silent');

const noop: Migration = { up: async () => {} };
const broken: Migration = {
    async up(db) {
        await sql`select * from missing_table`.execute(db);
    },
};

// Ligne de journal sans les champs qui changent à chaque exécution.
function stable(line: LogLine | undefined): LogLine {
    return Object.fromEntries(
        Object.entries(line ?? {}).filter(([key]) => !['time', 'pid', 'hostname'].includes(key)),
    );
}

// Migrations au démarrage du serveur (jalon 013, D5), chaque test dans un schéma vierge (D14).
describe('migrateOnStartup', () => {
    let schema: TestSchema;
    let db: Kysely<unknown>;
    let lines: LogLine[];
    let logger: ReturnType<typeof createLogger>;

    beforeEach(async () => {
        schema = await createTestSchema();
        db = createDatabase(schema.url, silentLogger);
        const capture = captureLogs();
        lines = capture.lines;
        logger = createLogger('info', capture.destination);
    });

    afterEach(async () => {
        await db.destroy();
        await schema.drop();
    });

    it('applique les migrations et journalise leurs noms', async () => {
        await migrateOnStartup(db, { '0001-first': noop, '0002-second': noop }, logger);

        expect(lines.map(stable)).toEqual([
            {
                level: 30,
                msg: 'migrations appliquées',
                applied: ['0001-first', '0002-second'],
            },
        ]);
    });

    it('journalise une base déjà à jour, sans migration appliquée', async () => {
        await migrateToLatest(db, { '0001-first': noop });

        await migrateOnStartup(db, { '0001-first': noop }, logger);

        expect(lines.map(stable)).toEqual([{ level: 30, msg: 'base à jour', applied: [] }]);
    });

    // Rollback de Render (D17) : le serveur démarre, mais la ligne d'avertissement dit pourquoi
    // le schéma porte des migrations que le code ne connaît pas.
    it('avertit quand la base est en avance sur le code', async () => {
        await migrateToLatest(db, { '0001-first': noop, '0002-second': noop });

        await migrateOnStartup(db, { '0001-first': noop }, logger);

        expect(lines.map(stable)).toEqual([
            { level: 30, msg: 'base à jour', applied: [] },
            {
                level: 40,
                msg: 'base en avance sur le code : migrations inconnues ignorées (rollback ?)',
                ahead: ['0002-second'],
            },
        ]);
    });

    // L'échec remonte à main.ts, qui le journalise en fatal et sort avec le code 1 (D5).
    it('laisse remonter l’échec d’une migration, sans rien journaliser', async () => {
        await expect(
            migrateOnStartup(db, { '0001-first': noop, '0002-broken': broken }, logger),
        ).rejects.toThrow(/0002-broken/);
        expect(lines).toEqual([]);
    });
});
