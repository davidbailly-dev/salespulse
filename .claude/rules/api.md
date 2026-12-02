---
paths:
  - "apps/api/**"
  - "eslint.config.mjs"
  - "/package.json"
---

# Backend (`apps/api/`)

Règle chargée avec les fichiers d'`apps/api`, `eslint.config.mjs` et le `package.json` racine.

## Serveur

- `apps/api` a un serveur et une base PostgreSQL (jalon 013), sans être déployé : le CI le teste et vérifie qu'il démarre, migrations comprises ; Render lance Next.js seul (`npm start`) jusqu'au jalon « Déploiement du socle » (`docs/roadmap.md`).
- **Serveur unique** (jalon 007, D22 ; jalon 011) : `start:server` lance `node --import tsx` (jamais la commande `tsx`, dont le relais des signaux tue le serveur par `SIGKILL` pendant une requête : jalon 011, D12), précédé d'`exec` à chaque niveau pour que `SIGTERM` traverse le `sh` des scripts npm (`dash` sous Ubuntu et Render ne s'efface pas de lui-même) ; `dev:server` lance `tsx watch` en excluant `apps/web`, rechargée par Next.js lui-même (sinon les fichiers générés dans `.next/` le relancent en boucle). Variables : `PORT` (3000), `NODE_ENV` (`production`, posé à `development` par `dev:server` : jalon 011, D13), `LOG_LEVEL` (`info`), `DATABASE_URL` (obligatoire, sans valeur par défaut, jamais recopiée dans un message : jalon 013, D6), validées au démarrage. `dev:server` charge le `.env` de la racine s'il existe (copié depuis `.env.example`) ; `start:server` ne lit que l'environnement.

## Tests

- **Tests de `apps/api`** : Vitest (`apps/api/vitest.config.mts`) en `node`, `*.test.ts` seulement. Couverture de `apps/api/src/**`, hors helpers de test (`src/testing/`), sans seuil.
- Un seul fichier : `npm test -w @salespulse/api -- src/shared/domain/money.test.ts` (chemin relatif à `apps/api`).
- **Tests contre la base** (jalon 013, D8 et D14) : les tests de `apps/api` demandent une PostgreSQL (`npm run db:up`), jamais sautés : sans serveur joignable, la suite échoue avec la commande à lancer. Le `globalSetup` crée dans la base de `TEST_DATABASE_URL` (par défaut `salespulse_test`, déclarée par `compose.yaml`) un schéma au nom unique, y applique les migrations et le supprime à la fin ; les tests y accèdent par `inject('testDatabaseUrl')`. Un test qui écrit le fait dans une transaction annulée ; un test qui a besoin d'un schéma vierge (migrations) le crée par `createTestSchema()` (`apps/api/src/testing/`) et le supprime. Le code ne crée ni ne supprime jamais de base.
- Spécificités de TDD :
  - value objects : une fonction de fabrique par value object, testée par ce qu'elle accepte et par le code de la `DomainError` de chaque refus, lu avec `errorCodeOf` (`apps/api/src/testing/`) ;
  - use cases : testés avec les adapters en mémoire (`InMemoryOrderRepository`…, dans `infrastructure/`), jamais avec une base ; les adapters de lecture SQL, contre une vraie PostgreSQL (`docs/domain-model.md`, « Écriture et lecture ») ;
  - fuseaux horaires : changements d'heure attendus choisis dans le passé, que les mises à jour de la base tz embarquée par Node ne changent pas, et vérifiés avec une seconde base, celle du système (`TZ=Europe/Paris date -d …`) ;
  - règle d'imports : une interdiction ajoutée à `eslint.config.mjs` se prouve par un import interdit temporaire qui fait échouer `npm run lint`, sortie montrée, puis retiré.

## Base de données

Décisions du jalon 013 (`docs/milestones/013-database.md`), citées par leur numéro :

- **Connexion** : `apps/api/src/server/database.ts`, `createDatabase(url, logger)`, une instance Kysely sur un pool `pg` (D3), fermée par `destroy()` à l'arrêt, après le serveur. Conversions propres au pool (D7) : `date` lu en chaîne `AAAA-MM-JJ`, `timestamptz` en `Date`, `int8` en `number` refusé hors des entiers sûrs. Délai de connexion de 10 secondes (D19). Limites connues, à traiter avec les premières requêtes d'agrégat (jalon « Indicateurs côté serveur ») : `sum(bigint)` et `avg()` reviennent en `numeric`, lu en chaîne ; les tableaux de `date` et d'`int8` (`array_agg`) ne passent pas par ces conversions, et une `date` y revient en `Date` décalée selon le fuseau du processus. Une connexion perdue, inactive ou prêtée, est journalisée une fois par son code et son message de PostgreSQL seulement, sans arrêter le processus : une erreur de `pg` peut porter le client et sa configuration, ne jamais la journaliser entière.
- **Migrations** (D4, D13, D16 à D18) : une par fichier, `apps/api/src/migrations/NNNN-<nom>.ts`, déclarée dans la liste explicite de `migrations/index.ts` ; écrite avec le constructeur de schéma de Kysely, sur le `Kysely<any>` qu'elle reçoit, pour rester figée ; jamais modifiée ni renommée une fois mergée, la base gardant la trace des noms appliqués. Vers l'avant seulement, sans `down`.
- **Migrations *expand / contract*** (D4) : le retour en arrière passe par le rollback de Render, l'ancienne version du code tournant sur le nouveau schéma. Une migration laisse donc fonctionner la version précédente : ajouter une colonne nullable ou avec valeur par défaut, une table, un index ; renommer ou supprimer en deux temps, la suppression dans une version ultérieure à celle du code qui cesse de s'en servir.
- **Exécution** : au démarrage du serveur, avant l'écoute (D5), par `migrateOnStartup` (`server/startupMigrations.ts`), qui journalise les migrations appliquées. `migrateToLatest` (`server/migrations.ts`) est un exécuteur maison, pas le Migrator de Kysely (D18) : une seule transaction pour toutes les migrations en attente (D16), verrou consultatif propre au schéma, table de suivi `schema_migrations` du schéma courant. Une base en avance sur le code (rollback) est tolérée et signalée en `warn` ; tout autre écart d'historique arrête le démarrage (D17). Une instruction que PostgreSQL refuse dans une transaction (`create index concurrently`) demandera une migration à part, à concevoir (D16).
- **Conventions du schéma** (D12) : tables au pluriel et colonnes en `snake_case`, en anglais ; clé primaire `id uuid`, UUID v7 fourni par l'application, sans valeur par défaut (D10) ; `organization_id` non nul et clé étrangère sur chaque table d'une organisation ; instants en `timestamptz`, jours locaux en `date`, montants en `bigint` d'unités mineures avec une colonne de devise `char(3)`, références externes en `text`. Une table naît avec le code qui l'écrit et la teste (D1).
- **Isolation entre organisations** (D11, P11) : un repository exige l'organisation à chaque requête, et chaque repository a un test d'isolation (données de deux organisations, seules celles de l'organisation demandée sont lues ou modifiées). La sécurité au niveau des lignes se réexamine au jalon « Authentification ».
- La façon dont un repository reçoit la connexion et les types de ses tables se tranche au premier repository : la règle d'imports interdit à `infrastructure/` d'importer `server/` (D13).

## Architecture

Le modèle du domaine est décrit dans `docs/domain-model.md` (bounded contexts, entities, value objects, invariants, écriture et lecture, correspondance des statuts des plateformes) : le lire avant de toucher à `apps/api`. Les décisions et leurs raisons sont dans le jalon 010 (`docs/milestones/010-data-model.md`), citées par leur numéro (D3, D31…). L'essentiel au quotidien :

- Architecture hexagonale : `apps/api/src/<contexte>/{domain,application,infrastructure}` et un `index.ts` par contexte (`organizations`, `shops`, `sales`, `analytics`, `billing` à venir), plus un shared kernel `apps/api/src/shared/domain/` (`Money`, `CurrencyCode`, `IanaTimezone`, `LocalDay`, `DomainError`).
- Serveur (jalon 011) : `apps/api/src/app.ts` est le composition root (`createApp({ version, logger, fallback })`, sans effet de bord, testé par `supertest`) ; `apps/api/src/main.ts`, le point d'entrée, seul module à effets (configuration, base et migrations, Next.js en repli, écoute, arrêt propre), vérifié par le CI. `apps/api/src/server/` porte l'infrastructure transverse (configuration, logger pino, ligne de journal par requête, `/health`, gestionnaire d'erreurs, arrêt propre, connexion à la base, exécution des migrations) et n'importe aucun contexte. Les routes Express sous `/api` ne doivent pas reprendre les chemins des routes de démonstration de Next.js tant qu'elles existent : Express passe la main à Next.js pour tout ce qu'il ne prend pas.
- Règle d'imports, vérifiée par `eslint.config.mjs` (`apiLayers`) : `domain/` n'importe que son dossier et `shared/domain/`, aucun paquet externe ; `application/` ajoute son domaine et l'`index.ts` d'un autre contexte, aucun paquet externe ; `infrastructure/` importe tout sauf l'intérieur d'un autre contexte. Les `*.test.ts` sont exemptés. Ses expressions régulières supposent `domain/` à plat (un fichier par entity ou value object, nommé en camelCase) : les revoir avec des sous-dossiers par aggregate.
- `domain/` est pur et déterministe : ni entrée/sortie, ni horloge (`now` en paramètre), ni bibliothèque. Les fuseaux horaires passent par `Intl`.
- Value objects : types en lecture seule et marqués (branded), produits par une fonction de fabrique qui vérifie l'invariant (`money()` produit un `Money`), sans classes ; une liste fermée de valeurs (`OrderStatus`) est une union de littéraux tirée d'un tableau figé, sans marque. Une valeur invalide lève une `DomainError` avec un code stable (`invalid-money`, `currency-mismatch`…).
- Les règles métier n'existent qu'une fois, en TypeScript : les champs dont la lecture a besoin (« compte dans les indicateurs », jour local, ventes nettes HT) sont calculés à l'écriture, et le SQL ne fait que filtrer, additionner et regrouper.
