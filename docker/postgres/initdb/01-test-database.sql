-- Base des tests de apps/api (jalon 013, D14), à côté de la base de développement `salespulse`
-- créée par POSTGRES_DB. Exécuté par l'image PostgreSQL à la création du volume seulement : sur un
-- volume existant, le recréer (`docker compose down -v`, puis `npm run db:up`).
-- Chaque exécution des tests y travaille dans un schéma jetable, créé et supprimé par le
-- globalSetup de Vitest ; le code ne crée jamais de base.
CREATE DATABASE salespulse_test OWNER salespulse;
