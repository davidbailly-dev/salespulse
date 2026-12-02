import type { Migrations } from '../server/migrations';
import { organizations } from './0001-organizations';

// Migrations du schéma, appliquées dans l'ordre de leurs noms (jalon 013, D4). Liste explicite,
// vérifiée par le compilateur, sans lecture du dossier. Un nom n'est jamais réutilisé ni
// renommé : la base garde la trace des noms appliqués.
export const migrations: Migrations = {
    '0001-organizations': organizations,
};
