import { sql } from 'kysely';
import type { Migration } from 'kysely/migration';

// Organisations, racine de toutes les données (P11 ; jalon 013, D1). Conventions du schéma
// (D12) : identifiant uuid fourni par l'application, sans valeur par défaut (D10) ; fuseau IANA
// en texte, vérifié par le domaine ; instant de création en timestamptz.
// Figée une fois déployée : un changement passe par une nouvelle migration (D4).
export const organizations: Migration = {
    async up(db) {
        await db.schema
            .createTable('organizations')
            .addColumn('id', 'uuid', (column) => column.primaryKey())
            .addColumn('name', 'text', (column) => column.notNull().check(sql`name <> ''`))
            .addColumn('timezone', 'text', (column) => column.notNull())
            .addColumn('created_at', 'timestamptz', (column) => column.notNull())
            .execute();
    },
};
