import type { Kysely } from 'kysely';
import type { Logger } from 'pino';

import { migrateToLatest, type Migrations } from './migrations';

// Migrations au démarrage du serveur (jalon 013, D5), avant l'écoute du port : la ligne de
// journal dit ce qui a été appliqué. Un échec remonte à main.ts, qui le journalise en fatal et
// sort avec le code 1.
export async function migrateOnStartup<DB>(
    db: Kysely<DB>,
    migrations: Migrations,
    logger: Logger,
): Promise<void> {
    const { applied, ahead } = await migrateToLatest(db, migrations);
    logger.info({ applied }, applied.length === 0 ? 'base à jour' : 'migrations appliquées');
    // Rollback de Render (D17) : le serveur démarre, la ligne dit pourquoi le schéma porte des
    // migrations que le code ne connaît pas.
    if (ahead.length > 0) {
        logger.warn(
            { ahead },
            'base en avance sur le code : migrations inconnues ignorées (rollback ?)',
        );
    }
}
