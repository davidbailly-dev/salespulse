# Jalon 013 — Base de données ✅

Branche : `feature/database` (depuis `develop`). Livré dans : —

## Objectif

`apps/api` se connecte à une PostgreSQL (Docker en local, service du CI), applique ses
migrations versionnées au démarrage du serveur, et ses tests tournent contre une vraie base
jetable. La première table, `organizations`, prouve toute la chaîne. Render continue de lancer
Next.js seul jusqu'au jalon « Déploiement du socle ».

## Contexte

- Le jalon 007 a choisi PostgreSQL : Neon en production (région Frankfurt), Docker en local
  (P1), migrations appliquées au démarrage faute de commande de pré-déploiement en offre gratuite
  (jalon 007, D22), tests d'intégration sur une base jetable (jalon 007, D23 et D24).
- Le jalon 010 a fixé le modèle (`docs/domain-model.md`) et laissé à ce jalon la version des
  UUID (jalon 010, D23), la sécurité au niveau des lignes en option (jalon 010, D28) et la base
  jetable des tests des adapters de lecture (jalon 010, D42).
- Le jalon 011 a livré le serveur unique (`createApp`, `main.ts`, arrêt propre) et prévu que la
  vérification de la base rejoigne `/health` avec elle (jalon 011, D7).
- Aucun aggregate n'est encore codé : le domaine n'a que des value objects. Les premiers
  repositories arrivent avec l'authentification (organisations) et la synchronisation (ventes,
  boutiques).

## Décisions

- **D1 (2026-11-27) — Périmètre : le socle et la table `organizations`** : ce jalon pose la
  connexion, les migrations, les tests contre une base et le CI, avec une seule table,
  `organizations`, racine de toutes les autres (P11) et première dont l'authentification aura
  besoin. Les tables de Boutiques et de Ventes, avec l'index sur (organisation, jour local)
  (jalon 010, D42), naissent au jalon « Synchronisation » avec les aggregates et les
  repositories qui les écrivent.
  - Raisons : une table naît avec le code qui l'écrit et la teste ; une fois déployé, un schéma
    ne se corrige plus que par migration rétrocompatible, et des tables jamais lues seraient
    figées avant d'avoir servi ; la pull request reste sous le seuil de 800 lignes.
  - Alternative écartée : toutes les tables du modèle dès maintenant, comme le prévoyait
    l'index de la roadmap, sans code pour les écrire ni les lire.
- **D2 (2026-11-27) — PostgreSQL 18** : même version majeure en local, dans le CI et chez Neon,
  si Neon la propose en version stable en région Frankfurt (vérifié en phase A), sinon 17.
- **D3 (2026-11-27) — `pg` et Kysely** : pilote `pg` (node-postgres) et constructeur de requêtes
  Kysely, sans ORM.
  - Raisons : les requêtes d'agrégat restent du SQL lisible (`SUM`, `GROUP BY`), typé par
    TypeScript, si bien qu'une colonne renommée casse la compilation ; les repositories
    traduisent eux-mêmes entre lignes et aggregates, le domaine restant pur ; Kysely fournit un
    exécuteur de migrations avec verrou.
  - Alternatives écartées : SQL brut avec `pg`, dont les types de lignes s'écrivent et se
    vérifient à la main ; Drizzle, qui génère les migrations par différence de schéma, moins
    maîtrisable pour des migrations rétrocompatibles ; Prisma, client généré, langage de schéma
    propre et moteur à part, plus lourd et orienté entities chargées ; `postgres` (porsager),
    moins répandu et sans constructeur typé.
- **D4 (2026-11-27) — Migrations Kysely, vers l'avant seulement** : une migration par fichier
  TypeScript numéroté (`0001-organizations.ts`) dans `apps/api/src/migrations/`, déclarée dans
  une liste explicite (`migrations/index.ts`), sans lecture du dossier. Chaque migration reçoit
  un `Kysely<any>`, pour rester figée quels que soient les types courants. Pas de migration
  `down` : un retour en arrière passe par le rollback de Render, l'ancienne version tournant
  sur le nouveau schéma (migrations *expand / contract*, convention reportée dans
  `.claude/rules/api.md`).
  - Raisons : la liste explicite est vérifiée par le compilateur et ne dépend ni du dossier ni
    du chargeur ; une migration `down` ne serait jamais exercée en production.
  - Le verrou du Migrator empêche deux instances qui démarrent ensemble d'appliquer deux fois
    la même migration.
- **D5 (2026-11-27) — Migrations au démarrage du serveur** : `main.ts` applique les migrations
  en attente avant d'écouter le port ; un échec donne une ligne `fatal` qui nomme la migration,
  et le code de sortie 1. En place dès ce jalon, en local et dans le CI ; Render en profitera au
  jalon « Déploiement du socle ».
- **D6 (2026-11-27) — `DATABASE_URL` obligatoire, sans valeur par défaut** : `loadConfig` exige
  une URL `postgres://` ou `postgresql://`, et son message d'erreur ne la recopie jamais (elle
  porte le mot de passe, P16). En local, `dev:server` charge un fichier `.env` (déjà ignoré par
  Git), copié depuis un `.env.example` versionné qui pointe sur la base Docker.
  - Raison : une valeur par défaut doit être la plus sûre (jalon 011, D13) ; une URL par défaut
    connecterait une production mal configurée à une base inattendue.
- **D7 (2026-11-27) — Conversion des types à la lecture** : `date` est lu en chaîne `AAAA-MM-JJ`,
  jamais en `Date` ; `timestamptz` en `Date` UTC ; `int8` en `number`, refusé hors des entiers
  sûrs (jalon 010, D33).
  - Raison : par défaut, `pg` construit une `Date` à minuit dans le fuseau du processus pour une
    colonne `date`, ce qui décale le jour local selon la machine (jalon 010, D34), et lit `int8`
    en chaîne.
- **D8 (2026-11-27) — Tests contre une base jetable, jamais sautés** : le `globalSetup` de
  Vitest crée une base au nom unique sur le serveur de `TEST_DATABASE_URL` (par défaut, la base
  Docker locale), y applique les migrations et la supprime à la fin. Chaque test qui écrit le
  fait dans une transaction annulée ; les tests des migrations créent leurs propres bases. Ces
  tests font partie de `npm test` : sans serveur joignable, la suite échoue avec un message qui
  dit de lancer `npm run db:up`.
  - Raison : un test sauté en silence passe pour vert, dans le CI comme en local (P21).
  - Coût accepté : `npm test` à la racine demande Docker ; `npm test -w @salespulse/web` reste
    sans base.
- **D9 (2026-11-27) — `/health` ne touche pas la base** : il reste une sonde du processus. La
  base est vérifiée au démarrage, par les migrations (D5), et ses pannes remontent par les
  erreurs des requêtes (puis Sentry, jalon « Ouverture aux testeurs »). Remplace ce que
  prévoyait le jalon 011, D7.
  - Raisons : le health check de Render appelle `/health` toutes les quelques secondes, ce qui
    empêcherait la mise en veille de Neon et consommerait le quota de calcul de l'offre
    gratuite ; une base injoignable ferait couper tout le trafic et redémarrer l'instance, sans
    rien réparer.
- **D10 (2026-11-27) — UUID v7** : les identifiants internes sont des UUID v7, ordonnés dans le
  temps, pour des insertions groupées en fin d'index (jalon 010, D23). Colonne `uuid` sans
  valeur par défaut : l'identifiant vient de l'application. Le port de génération et son
  adapter arrivent avec le premier aggregate (jalon « Authentification »).
- **D11 (2026-11-27) — Sécurité au niveau des lignes reportée** : l'isolation (P11) repose sur
  les repositories, qui exigent l'organisation à chaque requête, et sur un test d'isolation par
  repository (convention reportée dans `.claude/rules/api.md`). La sécurité au niveau des lignes
  (jalon 010, D28) se réexamine au jalon « Authentification ».
  - Raisons : sans repository ni contexte de requête, il n'y a rien à protéger ni de quoi poser
    l'organisation courante ; la synchronisation et le back-office traversent les
    organisations, ce qui demande un rôle de contournement à concevoir ; les rôles de Neon sont
    à vérifier.
- **D12 (2026-11-27) — Conventions du schéma** : tables au pluriel et colonnes en `snake_case`,
  en anglais comme le code (`organizations`, `organization_id`) ; clé primaire `id uuid` ;
  `organization_id` non nul et clé étrangère sur chaque table d'une organisation (jalon 010,
  D28) ; instants en `timestamptz`, jours locaux en `date`, montants en `bigint` d'unités
  mineures avec une colonne de devise `char(3)`, références externes en `text`. Reportées dans
  `.claude/rules/api.md`.
- **D13 (2026-11-27) — Emplacement du code** : connexion dans `apps/api/src/server/database.ts`,
  exécution des migrations dans `server/migrations.ts`, migrations dans `src/migrations/`, hors
  de tout bounded context : l'historique du schéma est unique et ses clés étrangères traversent
  les contextes. La façon dont un repository reçoit la connexion et ses types de tables se
  tranche au premier repository : la règle d'imports interdit à `infrastructure/` d'importer
  `server/`.
- **D14 (2026-11-30) — remplace D8 en partie : bases déclarées, schéma jetable par exécution** :
  le code ne crée ni ne supprime jamais de base. Chaque base est déclarée hors du code :
  `salespulse` (développement) par `compose.yaml`, `salespulse_test` (tests) par un script SQL
  d'initialisation monté dans `compose.yaml`, celle du CI par son service PostgreSQL, celle de
  production par l'utilisateur dans la console de Neon (jalon « Déploiement du socle »). Le
  `globalSetup` de Vitest crée dans la base de `TEST_DATABASE_URL` (par défaut `salespulse_test`)
  un schéma au nom unique, y applique les migrations et le supprime à la fin ; les tests des
  migrations créent leurs propres schémas. Le reste de D8 tient : transaction annulée pour chaque
  test qui écrit, tests jamais sautés, message qui dit de lancer `npm run db:up`.
  - Raisons : le rôle de l'application n'a pas besoin du droit `CREATEDB` (moindre privilège),
    comme chez Neon où la base est créée dans la console ; créer un schéma ne demande que d'être
    propriétaire de la base ; un schéma vierge par exécution garde les tests déterministes et
    permet de tester les migrations sur une base vide.
  - Alternatives écartées : bases jetables créées par le code (D8), qui demandent `CREATEDB` et
    une connexion d'administration ; bases créées à la main, étape de plus sur chaque poste et
    impossible dans le CI ; tests directement dans `salespulse_test`, à vider entre deux
    exécutions, sans base vierge pour les migrations.
  - En local, l'utilisateur créé par l'image Docker est superutilisateur : le moindre privilège
    ne s'y vérifie pas, il vaut pour le rôle de production.
- **D15 (2026-11-30) — Staging au jalon « Ouverture aux testeurs »** : pas d'environnement de
  staging au jalon « Déploiement du socle » ; il devient un prérequis de l'« Ouverture aux
  testeurs » : second service Render qui déploie `develop`, base Neon à part, données de
  démonstration ou de boutiques de test seulement, jamais celles de la production. Le
  « Déploiement du socle » garde la configuration prête à l'accueillir (services décrits dans
  `render.yaml`, aucune valeur propre à la production dans le code).
  - Raisons : le staging vérifie la livraison (déploiement, migrations sur une vraie base Neon,
    rollback, TLS, réveil à froid), ce que les tests ne vérifient pas ; tant que la production ne
    porte que des données de démonstration, une erreur s'y répare par le rollback de Render, alors
    qu'avec de vraies données une migration ratée touche un commerçant.
  - Reportée dans l'index de la roadmap ; ce jalon ne concerne que le développement et le test.
- **D16 (2026-12-02) — Migrations d'un démarrage dans une seule transaction** : les migrations en
  attente s'appliquent toutes dans une même transaction ; si l'une échoue, les suivantes ne
  s'appliquent pas et les précédentes du même démarrage sont annulées.
  - Raison : le schéma reste à la version que connaît le code déjà déployé, qui continue de
    tourner après un déploiement raté.
  - Limite : une instruction que PostgreSQL refuse dans une transaction (`create index
    concurrently`) demandera une migration à part, à concevoir le jour où une table volumineuse
    en aura besoin.
- **D17 (2026-12-02) — Base en avance sur le code tolérée, pour le rollback** : `migrateToLatest`
  accepte les migrations déjà exécutées que le code ne connaît pas quand elles sont postérieures
  à toutes les siennes : il n'applique rien et les rend, pour que `main.ts` les signale. Une
  migration inconnue antérieure à l'une de celles du code reste refusée, de même qu'une migration
  du code en attente sur une base en avance, ou antérieure à une migration déjà exécutée.
  - Raison : l'ancienne version relancée par le rollback de Render, sur lequel repose D4, doit
    démarrer sur le schéma de la nouvelle ; le Migrator de Kysely l'aurait refusé, dès qu'une
    migration exécutée manque à la liste du code.
  - Les autres écarts ne sont pas des rollbacks mais des divergences (migration renommée ou
    retirée, ajoutée sous un numéro déjà dépassé, version plus récente sur une autre branche) :
    les refuser évite de démarrer sur un schéma qui ne correspond à aucune version du code.
- **D18 (2026-12-02) — remplace en partie D3 et D4 : exécuteur de migrations maison** :
  `migrateToLatest` remplace le Migrator de Kysely, qui reste le constructeur de requêtes et
  fournit seulement le type `Migration`. Dans une transaction : verrou consultatif propre au
  schéma (`pg_advisory_xact_lock`), libéré à sa fin ; table de suivi `schema_migrations`
  (`name text` clé primaire, `applied_at timestamptz`) créée au besoin dans le schéma courant ;
  contrôle de l'historique (D17) ; migrations en attente appliquées puis inscrites (D16).
  - Raisons : le Migrator lit le catalogue de tous les schémas de la base pour savoir si sa table
    existe, et cette lecture échoue (`3F000`) quand un autre schéma est supprimé au même moment,
    ce que font les tests en parallèle, une exécution sur trois ; la tolérance du rollback (D17)
    demandait déjà de contourner son contrôle de l'historique. L'exécuteur maison tient en une
    soixantaine de lignes, toutes couvertes par les tests.
  - Alternatives écartées : tests de l'API en série (`fileParallelism: false`), plus lents, qui
    laissaient l'introspection et le contournement ; introspection restreinte au schéma courant
    par une sous-classe du dialecte, liée aux détails internes de Kysely et appliquée à toute la
    connexion.
- **D19 (2026-12-02) — Délai de connexion de 10 secondes** : `createDatabase` fixe
  `connectionTimeoutMillis` à 10 secondes, en constante ; il couvre l'ouverture d'une connexion
  et l'attente d'une connexion libre quand le pool est plein.
  - Raisons : par défaut, pg attend sans fin une base qui ne répond pas, et le serveur resterait
    bloqué au démarrage sans le dire, au lieu de la ligne `fatal` et du code 1 de D5 ; 10 secondes
    laissent le temps au réveil d'une base Neon en veille (quelques centaines de millisecondes,
    parfois quelques secondes) et font voir une panne vite.
  - Pas de variable d'environnement tant qu'aucun environnement ne demande une autre valeur ; pas
    de délai sur le verrou des migrations (une seconde instance attend la première) ni sur la
    durée des requêtes (`statement_timeout`, à voir avec les requêtes d'indicateurs).

## Phase A — Outillage local et dépendances ✅ (relecture légère)

- [x] Vérifier dans la documentation de Neon que PostgreSQL 18 est stable en région Frankfurt ;
  noter le résultat au Journal et, s'il change D2, une nouvelle décision.
- [x] `compose.yaml` (racine) : service PostgreSQL 18, utilisateur, mot de passe et base
  `salespulse`, port publié sur `127.0.0.1` seulement, volume nommé, health check.
- [x] `package.json` racine : scripts `db:up` (`docker compose up -d --wait`) et `db:down`.
- [x] `.env.example` : `DATABASE_URL` de la base Docker (D6).
- [x] `apps/api/package.json` : dépendances `pg` et `kysely`, `@types/pg` en développement
  (D3) ; `dev:server` charge `.env` s'il existe (D6).

## Phase B — Connexion et base de test ✅ (relecture critique)

- [x] `apps/api/src/server/config.ts` : `DATABASE_URL` obligatoire, schéma `postgres://` ou
  `postgresql://`, nommée sans sa valeur dans l'erreur (D6).
- [x] `compose.yaml` et son script SQL d'initialisation : base `salespulse_test` créée avec le
  volume (D14) ; volume existant : l'utilisateur le recrée (`docker compose down -v`).
- [x] `apps/api/src/server/database.ts` : `createDatabase(url)` rend une instance Kysely sur un
  pool `pg` et sa fermeture ; `date` en chaîne, `timestamptz` en `Date` UTC, `int8` en `number`,
  refusé hors des entiers sûrs (D7) ; reçoit aussi le logger : une connexion inactive perdue est
  journalisée (code et message de PostgreSQL seulement) sans arrêter le processus.
- [x] `apps/api/src/testing/database.ts` : `createTestSchema()` crée un schéma au nom unique
  dans la base de `TEST_DATABASE_URL` (par défaut `salespulse_test`) et rend l'URL qui y mène et
  sa suppression ; serveur injoignable : erreur qui dit de lancer `npm run db:up` (D8, D14).
- [x] `apps/api/vitest.globalSetup.ts` et `vitest.config.mts` : schéma de la suite créé avant
  les tests, supprimé après (D14) ; les migrations s'y branchent en phase C.

## Phase C — Migrations ✅ (relecture critique)

- [x] `apps/api/src/server/migrations.ts` : `migrateToLatest(db, migrations)` applique dans
  l'ordre les migrations en attente, ne refait rien au second appel, s'arrête à la première qui
  échoue en levant une erreur qui la nomme (sans appliquer les suivantes), et n'applique qu'une
  fois quand deux appels sont concurrents (D4) ; annule les précédentes du même appel (D16) ;
  tolère une base en avance sur le code et rend ses migrations inconnues (D17) ; exécuteur
  maison, sans le Migrator de Kysely (D18).
- [x] `apps/api/src/migrations/0001-organizations.ts` et `migrations/index.ts` : table
  `organizations` (`id uuid` clé primaire, `name text` non vide, `timezone text`,
  `created_at timestamptz`), selon D12 ; appliquée sur un schéma vierge par les tests (D14).
- [x] `apps/api/vitest.globalSetup.ts` : migrations appliquées au schéma de la suite (D14).

## Phase D — Serveur et intégration continue ✅ (relecture standard)

- [x] `apps/api/src/server/database.ts` : délai de connexion de 10 secondes (D19) ; commit à
  part, en relecture critique comme la connexion.
- [x] `apps/api/src/main.ts` : base créée depuis la configuration, migrations appliquées avant
  l'écoute, échec en `fatal` et code 1 (D5) ; pool fermé à l'arrêt propre, après le serveur.
  Logique extraite dans `server/startupMigrations.ts` (`migrateOnStartup`, testée) : migrations
  appliquées journalisées en `info`, base en avance en `warn` (D17).
- [x] `.github/workflows/ci.yml` : service PostgreSQL 18 dont la base est déclarée par le
  service (D14), `TEST_DATABASE_URL` pour `npm test`, `DATABASE_URL` pour l'étape de démarrage,
  qui remplace l'URL provisoire de la phase B ; le job garde son nom `checks`. Fait avant la
  phase C, pour que chaque commit soit vérifiable par le CI.
- [x] Vérification à la main, notée au Journal : `npm run db:up`, puis `npm run dev:server` et
  `npm run start:server` (après le build) appliquent la migration au premier démarrage et
  aucune au second ; `DATABASE_URL` absente ou base arrêtée : `fatal` et code 1, sans URL dans
  le journal ; `SIGTERM` arrête le serveur et ferme le pool.

## Phase E — Documentation ✅ (relecture légère)

- [x] `.claude/rules/api.md` : base et migrations (D4, D5, D12, D13, D16 à D19), migrations
  *expand / contract* écrites avec le constructeur de Kysely, tests contre la base (D8, D14),
  test d'isolation par repository (D11).
- [x] `.claude/rules/ci.md` : service PostgreSQL du CI.
- [x] `CLAUDE.md` : commandes `db:up` et `db:down`, `.env` pour `dev:server`, Docker requis par
  `npm test` à la racine.
- [x] `docs/stack.md` : PostgreSQL passe de « prévu » à « en place, pas encore déployé » ; entrée
  Kysely (D3).
- [x] `docs/domain-model.md` : UUID v7 (D10), conventions du schéma (D12), emplacement des
  migrations (D13).
- [x] README : relu contre la branche ; badges PostgreSQL et Kysely, comme Express, en place sans
  être déployé. Usage inchangé : `npm run dev` lance l'interface sans base.

## Phase F — Correctifs de la revue de code ✅ (relecture critique)

Points relevés par `/code-review` sur la branche, triés avec l'utilisateur.

- [x] `apps/api/src/server/database.ts` : une connexion coupée pendant son prêt (transaction en
  cours entre deux requêtes) n'arrête plus le processus : écouteur `error` posé sur chaque client
  à sa création, une seule ligne de journal par connexion perdue, transaction rejetée.
- [x] `apps/api/vitest.globalSetup.ts` : schéma de la suite supprimé quand ses migrations
  échouent ; vérifié à la main avec une migration cassée temporaire (aucun schéma laissé, un sans
  le correctif).
- [x] `apps/api/src/testing/database.ts` : délai de connexion de 10 secondes (comme D19) ;
  `search_path` ajouté au paramètre `options` de l'URL au lieu de le remplacer ; URL invalide
  refusée sans être recopiée dans le message.

## Journal

- 2026-11-30 : plan validé.
- 2026-11-30 : PostgreSQL 18 est stable chez Neon depuis le 2026-05-01 (changelog « Postgres 18
  GA ») et c'est la version par défaut des nouveaux projets ; aucune restriction de région
  (Frankfurt, `aws-eu-central-1`, compris) ni de plan n'est documentée, l'offre gratuite n'étant
  pas citée explicitement : à confirmer à la création du projet (jalon « Déploiement du socle »),
  la version majeure ne changeant ensuite que par un nouveau projet. D2 tient : PostgreSQL 18.
- 2026-11-30 : depuis PostgreSQL 18, l'image Docker officielle range ses données sous
  `/var/lib/postgresql/18/docker` ; le volume de `compose.yaml` se monte donc sur
  `/var/lib/postgresql`, et non plus sur `/var/lib/postgresql/data` comme avant la 18.
- 2026-11-30 : `tsx watch` transmet `--env-file-if-exists` à Node, qui charge `.env` sans
  dépendance de plus (`dotenv` inutile) ; une variable déjà présente dans l'environnement
  l'emporte sur le fichier.
- 2026-11-30 : la phase B se découpe en deux commits au lieu d'un, pour garder des lots courts
  en relecture critique. `DATABASE_URL` devenant obligatoire, l'étape de démarrage du CI la
  reçoit dès ce premier commit (vers une base encore absente, inutilisée avant la phase D), sans
  quoi le serveur ne démarrerait plus. `start:server` ne charge pas `.env` (D6 ne vise que
  `dev:server`) : à trancher pour la vérification à la main de la phase D.
- 2026-11-30 : `z.url` retire les espaces autour de l'URL avant de l'accepter, là où `PORT`
  refuse `" 3000"` ; écart laissé tel quel, la valeur gardée étant propre.
- 2026-11-30 : sous SELinux en mode `Enforcing` (Fedora), le conteneur ne lit pas un dossier
  monté depuis le répertoire personnel : le montage des scripts d'initialisation prend l'option
  `z`, ignorée hors SELinux. Volume recréé par l'utilisateur : script exécuté, `salespulse_test`
  appartient à `salespulse`, qui peut y créer un schéma.
- 2026-11-30 : ni pg-pool ni Kysely n'écoutent l'événement `error` du pool, émis quand une
  connexion inactive est coupée (redémarrage de la base, réseau, Neon) ; sans écouteur, il
  arrête le processus. `createDatabase` reçoit le logger et l'écoute ; test par
  `pg_terminate_backend`. Le SQL brut n'y changerait rien, le pool étant celui de `pg`.
- 2026-11-30 : pg-pool attache le client à l'erreur (`error.client`) ; pino recopierait l'hôte,
  l'utilisateur, la base et la configuration (le mot de passe est non énumérable, donc absent du
  JSON, contrairement à ce que laissait croire l'affichage de Vitest) : seuls le code et le
  message de PostgreSQL sont journalisés. À garder en tête pour le gestionnaire d'erreurs
  d'Express et Sentry, qui journaliseront des erreurs de pg.
- 2026-11-30 : reportés en phase D, avec `main.ts` : délai de connexion
  (`connectionTimeoutMillis`, attente sans fin par défaut). Hors périmètre tant qu'aucune colonne
  n'en a besoin : tableaux de `date` et d'`int8`, laissés aux conversions par défaut de pg.
- 2026-11-30 : l'URL du schéma de test porte `options=-c search_path=<schéma>`, que pg transmet
  à PostgreSQL : `createDatabase` reste inchangé et le code testé ignore qu'il tourne dans un
  schéma. Les schémas laissés par un arrêt brutal ne sont pas nettoyés (option retenue avec
  l'utilisateur) : sans effet sur les tests, chaque exécution ayant le sien, et `docker compose
  down -v` remet tout à zéro. Vérifié par l'utilisateur : en mode watch, le schéma de la suite
  existe, et Ctrl+C le supprime (le nettoyage du `globalSetup` s'exécute à l'interruption).
- 2026-11-30 : pg signale que `sslmode=require`, celui des URL fournies par Neon, changera de
  sens à sa prochaine version majeure (alias de `verify-full` aujourd'hui, sémantique de libpq
  ensuite) : écrire `sslmode=verify-full` au jalon « Déploiement du socle ».
- 2026-11-30 : depuis le schéma jetable, `npm test` demande une PostgreSQL ; le service du CI,
  prévu en phase D, est avancé avant la phase C pour que chaque commit reste vérifiable par le
  CI. Une seule base dans le CI, `salespulse` : les tests y travaillent dans leurs schémas, le
  serveur démarre dans `public`. La simulation en local (`TEST_DATABASE_URL` vers `salespulse`)
  a révélé un test qui attendait le nom `salespulse_test` en dur : il lit maintenant le nom dans
  l'URL.
- 2026-12-02 : `node_modules` datait d'avant la phase A, sans `kysely` ni `pg` : réinstallé par
  `npm ci`, lock inchangé. Depuis Kysely 0.29, le Migrator et le type `Migration` s'importent de
  `kysely/migration`.
- 2026-12-02 : lu dans le code du Migrator de Kysely avant de l'utiliser : sans
  `migrationTableSchema`, il cherche sa table de suivi dans tous les schémas de la base et la
  croit présente dès qu'un autre schéma de test en a une ; il refuse une base qui a exécuté une
  migration absente de la liste du code, ce qui aurait cassé le rollback prévu par D4 (tolérance
  ajoutée, D17, choisie avec l'utilisateur plutôt que reportée au « Déploiement du socle ») ; il
  applique toutes les migrations d'un appel dans une seule transaction (D16).
- 2026-12-02 : même avec `migrationTableSchema`, la suite de l'API échouait une fois sur trois
  (`3F000` dans `get_namespace_oid`) : l'introspection du Migrator lit les tables de tous les
  schémas et appelle `has_schema_privilege` et `pg_get_serial_sequence` sur leur nom, qui
  échouent quand un autre fichier de tests supprime son schéma pendant la requête. Exécuteur
  maison (D18), choisi avec l'utilisateur ; les tests du Migrator, passés d'abord contre lui,
  restent la spécification, complétés de deux cas d'historique divergent qu'il refusait aussi.
  Suite de l'API stable ensuite (cinq exécutions de suite au vert).
- 2026-12-02 : un `npx prettier --write` lancé sans configuration a reformaté les fichiers à deux
  espaces ; le dépôt n'a pas de configuration Prettier. Reformatés avec `--tab-width 4
  --single-quote --print-width 100`, les options qui reproduisent le style existant.
- 2026-12-02 : avec l'exécuteur maison et ses tests, la branche atteint environ 870 lignes (tests
  compris, documentation exclue), au-delà du seuil de 800 avant la table `organizations` et
  `main.ts`. Dépassement accepté par l'utilisateur plutôt qu'une seconde pull request ; à
  signaler dans la description de la pull request.
- 2026-12-02 : l'erreur de pg à l'expiration du délai (« Connection terminated due to connection
  timeout ») ne contient ni l'URL ni le mot de passe. `start:server` reste sans `.env` (D6) : la
  vérification à la main lui passera `DATABASE_URL` dans la commande.
- 2026-12-02 : la base qui répondait sur `127.0.0.1:5432` depuis le début de la phase B n'était
  pas celle du projet, mais le conteneur `salespulse-postgres` d'un ancien projet (mêmes
  identifiants, `restart: unless-stopped`), dont la base `salespulse` portait déjà une table
  `schema_migrations` d'un autre outil (`001_init.sql`). Le premier `start:server` a refusé de
  démarrer (historique incohérent, D17), sans rien modifier : la transaction a été annulée. Les
  tests des phases B et C avaient tourné dans ses schémas jetables. Conteneur et volume supprimés
  par l'utilisateur, base du projet lancée ; suite relancée au vert sur elle.
- 2026-12-02 : vérification à la main, sur le build, `DATABASE_URL` passée dans la commande :
  premier démarrage, `migrations appliquées` (`0001-organizations`) ; second, `base à jour` ;
  `/health` renvoie la version, `/dashboard` répond 200, `SIGTERM` arrête avec le code 0. En
  `fatal` et code 1, sans le mot de passe dans le journal : `DATABASE_URL` absente, port fermé
  (base arrêtée simulée, Docker n'étant pas accessible à l'agent), mauvais mot de passe, serveur
  muet (sortie après 12 s, délai de D19 compris). pino ajoute le message de la cause à celui de
  l'erreur : une migration en échec donne `Migrations impossibles : <nom> a échoué: <raison de
  PostgreSQL>`. `dev:server` : `base à jour`, `/health` répond, `SIGTERM` l'arrête proprement.
- 2026-12-02 : le commit prévu pour la phase C se découpe en deux (exécution des migrations, puis
  table `organizations`), pour des lots plus courts en relecture critique.
- 2026-12-02 : `/code-review` relève que le processus s'arrête quand PostgreSQL coupe une
  connexion prêtée : pg-pool retire son écouteur `error` le temps du prêt, Kysely n'en pose aucun.
  Vérifié par l'expérience : une requête active est rejetée proprement, mais une transaction
  coupée entre deux requêtes arrête le processus (`Unhandled 'error' event`), migrations du
  démarrage comprises. Une connexion prêtée émet alors deux erreurs (celle de PostgreSQL, puis la
  fin du socket). Reportés avec l'utilisateur : les tableaux de `date` et d'`int8`, non convertis
  (aucune requête n'en lit), et `sum(bigint)`, lu en chaîne car PostgreSQL le rend en `numeric`,
  au jalon « Indicateurs côté serveur ».

## Workflow Git

- `docs:` pour ce plan (fichier du jalon, index de la roadmap) ;
- `chore:` pour Docker, les scripts et les dépendances (phase A) ;
- `feat:` pour `DATABASE_URL` obligatoire dans la configuration, avec sa valeur dans l'étape de
  démarrage du CI (phase B) ;
- `chore:` pour la base `salespulse_test` déclarée dans `compose.yaml` (phase B) ;
- `feat:` pour la connexion à PostgreSQL et ses conversions de types (phase B) ;
- `feat:` pour le schéma jetable des tests et le `globalSetup` (phase B) ;
- `ci:` pour le service PostgreSQL du CI (phase D, avancé avant la phase C) ;
- `feat:` pour l'exécution des migrations (phase C) ;
- `feat:` pour la table `organizations`, appliquée au schéma des tests (phase C) ;
- `feat:` pour le délai de connexion (phase D, relecture critique) ;
- `feat:` pour les migrations au démarrage du serveur (phase D) ;
- `docs:` pour la documentation durable (phase E) ;
- `fix:` pour la connexion coupée pendant son prêt (phase F, relecture critique) ;
- `fix:` pour l'outillage de test : nettoyage, délai, options et URL (phase F) ;
- `docs:` pour clore le jalon.

Points d'arrêt : à chaque commit des phases B et C (relecture critique : test rouge, puis diff),
en fin de phase D (relecture standard). Merge par pull request une fois `checks` au vert, après
`/code-review` et `/security-audit` (zone critique). Aucun changement visible pour
l'utilisateur, Render lançant toujours Next.js seul : pas de release pour ce jalon.

Taille estimée, commentaires compris : environ 280 lignes de code de production (dont 30 de CI
et de Docker) et 420 lignes de tests et de helpers, soit 700 lignes, proche du seuil de 800. Un
dépassement se signale avant la phase où il apparaît.

## Critères d'acceptation

- `npm test`, `npm run lint`, `npm run typecheck` et `npm run build` sans erreur en local, base
  Docker lancée.
- `npm test` sans serveur PostgreSQL joignable échoue, avec un message qui dit de lancer
  `npm run db:up`.
- `npm run start:server` après le build : la migration s'applique au premier démarrage, aucune
  au second ; le dashboard s'affiche et `/health` renvoie la version.
- Sans `DATABASE_URL`, ou base arrêtée : le serveur ne démarre pas (code 1), et le journal ne
  contient pas l'URL.
- `checks` au vert sur la pull request, tests contre la base et étape de démarrage comprises.

## Bilan

**Fait.** `apps/api` se connecte à PostgreSQL 18 (Docker en local, service du CI), applique ses
migrations au démarrage du serveur avant d'écouter le port, et ses tests tournent contre une
vraie base, chaque exécution dans un schéma jetable migré. La table `organizations` prouve la
chaîne. Render lance toujours Next.js seul.

**Chiffres.**
- Tests : 244 pour `apps/api` (20 fichiers), dont 47 dans les fichiers ajoutés par le jalon : connexion et
  conversions (17), outillage du schéma jetable (10), exécution des migrations (11), migrations
  au démarrage (4), table `organizations` (5) ; 685 pour `apps/web`, inchangés.
- Taille, commentaires compris : 354 lignes de production (dont 59 de CI, de Docker et de
  configuration) et 1 068 lignes de tests et de helpers, soit environ 1 420 lignes pour une
  estimation de 700. Dépassement du seuil de 800 signalé et accepté par l'utilisateur (Journal) :
  exécuteur maison et ses tests (D18), délai de connexion (D19), correctifs de la revue.
- 16 commits : 2 `docs:` de plan (plan, puis sa révision), 2 `chore:`, 7 `feat:`, un `ci:`,
  2 `fix:`, un `docs:` de documentation durable et ce `docs:` de clôture.

**Écarts avec le plan.**
- Bases déclarées hors du code et schéma jetable par exécution (D14) à la place des bases
  jetables créées par le code (D8).
- Service PostgreSQL du CI avancé avant la phase C, pour que chaque commit reste vérifiable.
- Exécuteur de migrations maison à la place du Migrator de Kysely (D18), après la découverte de
  son introspection de tous les schémas et de son refus d'une base en avance (D17) ; une seule
  transaction par démarrage (D16).
- Ajouts : délai de connexion (D19) ; staging reporté à l'« Ouverture aux testeurs » (D15) ;
  phase F pour les correctifs de `/code-review` (connexion prêtée coupée qui arrêtait le
  processus, outillage de test).
- Reportés : tableaux de `date` et d'`int8` et `sum(bigint)` en `numeric`, au jalon
  « Indicateurs côté serveur » ; TLS `verify-full` et rôles de production, au « Déploiement du
  socle » (audit de sécurité). Inscrits dans l'index de la roadmap et dans `.claude/rules/api.md`.

**Vérifications réellement faites.**
- `npm test`, `npm run lint`, `npm run typecheck` et `npm run build` sans erreur en local, sur la
  base du projet, à l'état final de la branche.
- `npm test` sans serveur joignable : échec avec le message qui dit de lancer `npm run db:up`
  (constaté avant le lancement de la base, en phase C).
- `start:server` après le build et `dev:server` : migration appliquée au premier démarrage,
  aucune au second, `/health` et `/dashboard` répondent, `SIGTERM` arrête avec le code 0.
- Échecs de démarrage en `fatal` et code 1, sans le mot de passe : `DATABASE_URL` absente, port
  fermé (base arrêtée simulée, Docker n'étant pas accessible à l'agent), mauvais mot de passe,
  serveur muet ; historique de migrations étranger refusé sans rien modifier (ancien conteneur).
- Chaque comportement critique prouvé par un test rouge, et par mutation quand le test était de
  caractérisation (verrou, contrôle de l'historique, délai de 10 s, connexion prêtée).
- `/code-review` (6 points : 4 corrigés, 2 reportés) et `/security-audit` en mode diff (aucun
  problème, 2 points à vérifier au déploiement).
- Reste à constater : `checks` au vert sur la pull request, tests contre la base et étape de
  démarrage comprises.

**Documentation durable.** Les décisions qui dépassent le jalon sont reportées dans
`.claude/rules/api.md` (base, migrations *expand / contract*, exécuteur, conventions du schéma,
tests contre la base, isolation par repository), `.claude/rules/ci.md`, `CLAUDE.md`,
`docs/stack.md` (PostgreSQL en place, entrée Kysely) et `docs/domain-model.md` (UUID v7, schéma
de la base). README : badges PostgreSQL et Kysely ; usage inchangé, la capture du Dashboard
reste juste.
