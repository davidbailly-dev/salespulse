import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

// Exécution des migrations (jalon 013, D4, D5, D16 à D18) : vers l'avant seulement, toutes dans
// une transaction, sous un verrou qui fait passer l'une après l'autre deux instances qui
// démarrent ensemble. Seule la méthode up() d'une migration est appelée.

// Migrations nommées, appliquées dans l'ordre de leurs noms (jalon 013, D4).
export type Migrations = Readonly<Record<string, Migration>>;

export type MigrationReport = {
    // Migrations appliquées par cet appel, dans l'ordre.
    readonly applied: readonly string[];
    // Migrations déjà exécutées par une version plus récente du code (rollback) : ignorées.
    readonly ahead: readonly string[];
};

function byName([a]: [string, Migration], [b]: [string, Migration]): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

// Applique dans l'ordre les migrations en attente, toutes dans une même transaction (D16) : si
// l'une échoue, aucune de cet appel ne reste appliquée, et l'erreur levée la nomme. Table de
// suivi et verrou sont ceux du schéma courant (search_path) : jamais d'introspection des autres
// schémas de la base (D18).
export async function migrateToLatest<DB>(
    db: Kysely<DB>,
    migrations: Migrations,
): Promise<MigrationReport> {
    const known = Object.entries(migrations).sort(byName);
    const lastKnown = known.at(-1)?.[0];

    return db.transaction().execute(async (trx) => {
        // Verrou consultatif propre au schéma, libéré à la fin de la transaction : une seconde
        // instance attend ici, puis voit les migrations de la première comme déjà faites. Pris
        // avant de créer la table de suivi, que deux créations simultanées feraient échouer.
        await sql`
            select pg_advisory_xact_lock(hashtext(current_schema() || '.schema_migrations'))
        `.execute(trx);
        await sql`
            create table if not exists schema_migrations (
                name text primary key,
                applied_at timestamptz not null default now()
            )
        `.execute(trx);
        const { rows } = await sql<{ name: string }>`
            select name from schema_migrations order by name collate "C"
        `.execute(trx);
        const executed = rows.map((row) => row.name);

        // Rollback de Render (D4, D17) : l'ancienne version démarre sur le schéma de la nouvelle,
        // dont les migrations postérieures à toutes les siennes lui sont inconnues.
        const ahead = executed.filter(
            (name) =>
                !Object.hasOwn(migrations, name) && (lastKnown === undefined || name > lastKnown),
        );
        // Le reste de l'historique doit être le début de la liste du code, sans rien en attente
        // si la base est en avance. Sinon les deux ont divergé : migration renommée ou retirée,
        // ajoutée sous un numéro déjà dépassé, ou version plus récente sur une autre branche.
        const history = executed.filter((name) => !ahead.includes(name));
        const pending = known.slice(history.length);
        const consistent =
            history.every((name, index) => known[index]?.[0] === name) &&
            (ahead.length === 0 || pending.length === 0);
        if (!consistent) {
            throw new Error(
                'Migrations impossibles : les migrations exécutées ' +
                    `(${executed.join(', ')}) ne correspondent pas ` +
                    `à celles du code (${known.map(([name]) => name).join(', ')})`,
            );
        }

        for (const [name, migration] of pending) {
            try {
                await migration.up(trx);
            } catch (error) {
                throw new Error(`Migrations impossibles : ${name} a échoué`, {
                    cause: error,
                });
            }
            await sql`insert into schema_migrations (name) values (${name})`.execute(trx);
        }
        return { applied: pending.map(([name]) => name), ahead };
    });
}
