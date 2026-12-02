# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Projet

SalesPulse : dashboard Next.js de monitoring des ventes e-commerce multi-boutiques, en lecture seule ; l'UI et les libellés sont en français. Aujourd'hui alimenté par des données mockées côté serveur (trois boutiques fictives heroic fantasy), il est en transition vers un SaaS multi-commerçant qui synchronise de vraies boutiques (section « Backend, dans l'ordre » de `docs/roadmap.md`, décisions du jalon 007).
Vision, utilisateurs, non-objectifs et principes techniques : `docs/vision.md` (à lire avant de proposer une fonctionnalité).

## Commandes

Toutes les commandes se lancent **depuis la racine** du dépôt. `dev`, `build` et `start` sont délégués au paquet `@salespulse/web`, `dev:server` et `start:server` au paquet `@salespulse/api` ; `typecheck`, `test` et `test:coverage` parcourent chaque workspace qui a le script (`--workspaces --if-present`), donc le CI aussi.

```bash
npm install
npm run dev        # http://localhost:3000 (redirige vers /dashboard)
npm run build
npm run db:up          # PostgreSQL locale (Docker), bases salespulse et salespulse_test ; db:down l'arrête
npm run dev:server     # serveur unique (Express + Next.js en développement), journaux mis en forme
npm run start:server   # serveur unique à partir du build (npm run build avant), journaux JSON
npm run lint       # eslint . sur tout le dépôt (config next core-web-vitals + typescript, règle d'imports d'apps/api)
npm run typecheck  # tsc --noEmit dans chaque paquet
npm test           # Vitest, exécution unique, dans chaque paquet qui a des tests (base lancée)
npm run test:coverage
npm run test:watch -w @salespulse/web   # watch : un paquet à la fois (@salespulse/web ou @salespulse/api)
npm test -w @salespulse/web -- src/lib/kpis/revenue.test.ts       # un seul fichier (chemin relatif à apps/web)
npm test -w @salespulse/api -- src/shared/domain/money.test.ts    # un seul fichier (chemin relatif à apps/api)
```

- Node est fixé à `24.22.1` (`.node-version`, `engines: >=24.22.1 <25`), à la racine.
- Base de données (jalon 013) : `npm test` à la racine demande la PostgreSQL locale (`npm run db:up`, Docker requis), les tests d'`apps/api` tournant contre elle ; `npm test -w @salespulse/web` s'en passe. Le serveur exige `DATABASE_URL` : `dev:server` la lit dans `.env` (copié depuis `.env.example`), `start:server` dans l'environnement. `npm run dev` lance l'interface seule, sans base.
- La racine n'a pas de `test:watch` : `npm run test:watch --workspaces` lancerait les paquets l'un après l'autre, et le premier watch ne rendrait jamais la main.
- TypeScript est en `strict: true` (options communes dans `tsconfig.base.json`).

## Structure du dépôt

Monorepo npm workspaces :

```
apps/web/            application Next.js (@salespulse/web) : interface et routes de démonstration
apps/api/            backend (@salespulse/api) : domaine, use cases et adapters, par bounded context
packages/contracts/  schémas Zod du format échangé entre l'API et l'interface (@salespulse/contracts)
docs/                documentation du projet (vision, stack, modèle du domaine, roadmap, jalons, conventions)
```

- Imports : relatifs à l'intérieur d'un paquet (pas d'alias `@/`), par nom de paquet entre paquets (`import { OrderSchema } from '@salespulse/contracts'`). Une app n'importe jamais depuis une autre : ce qu'elles partagent passe par un paquet.
- Un seul `package-lock.json`, à la racine.
- Avant de toucher à `apps/api` : lire `docs/domain-model.md` (modèle du domaine) ; les décisions du jalon 010 (`docs/milestones/010-data-model.md`) sont citées par leur numéro (D3, D31…).

## Règles chargées à la demande

L'architecture de chaque paquet et les conventions liées à un fichier sont dans `.claude/rules/`. Claude Code charge une règle quand l'agent lit, crée ou modifie un fichier de ses `paths:`, et la perd au `/compact` jusqu'au fichier suivant.

| Règle                                     | Chargée avec                                         |
| ----------------------------------------- | ---------------------------------------------------- |
| `api.md`                                  | `apps/api/**`, `eslint.config.mjs`, `package.json` racine |
| `web.md`                                  | `apps/web/**`                                        |
| `contracts.md`                            | `packages/contracts/**`                              |
| `readme.md`, `conventions/readme.md`      | `README.md`                                          |
| `release.md`, `conventions/changelog.md`  | `changelog.txt`, `package.json` racine, `docs/roadmap.md` (`release.md`) |
| `roadmap.md`, `conventions/roadmap-conventions.md` | `docs/roadmap.md`, `docs/milestones/**`     |
| `conventions/project-docs-conventions.md` | `docs/vision.md`, `docs/stack.md`                    |
| `ci.md`                                   | `.github/**`, `render.yaml`                          |

Les fichiers de `conventions/` sont des liens symboliques vers les conventions génériques de `docs/`, qui portent elles-mêmes leur en-tête `paths:`. Une consigne propre à un paquet ou à un fichier s'ajoute dans sa règle, pas ici.

Seuls Read, Write, Edit et un `cat` ou `head` sur un fichier chargent une règle : un Grep, un `sed -i` ou un heredoc n'en chargent aucune. Avant de modifier un fichier par le shell, le lire d'abord avec Read pour charger sa règle.

## Workflow Git

GitFlow (`docs/gitflow.md`, à lire avant d'ouvrir ou de merger une pull request, de démarrer une release ou un hotfix, de poser un tag) et conventions de commit :

@docs/commits.md

- Vérifier la branche (`git status`) avant toute modification. Sur `main` ou `develop`, créer d'abord la branche : `feature/<kebab-case>` depuis `develop`, `hotfix/<kebab-case>` depuis `main`, `release/X.Y.Z` depuis `develop`. Jamais de commit direct sur `main` ni sur `develop`.
- Confirmation explicite de l'utilisateur avant chaque commit, push, ouverture de pull request ou passage en « prête », merge, tag et suppression de branche.
- Merge par pull request seulement, une fois le job `checks` du CI au vert (vérification exigée par le ruleset GitHub), avec un commit de merge et le message par défaut de git (`--subject`, `--body ""`).
- Jamais : merger `main` ou `develop` en local, contourner une protection (`gh pr merge --admin`), réécrire l'historique d'une branche partagée (`rebase`, `reset`, `push --force`).
- Une release seulement pour un changement visible de l'utilisateur. Avant le passage de version, lire `.claude/rules/release.md` : fichiers qui portent la version, `npm version X.Y.Z --no-git-tag-version` (sans l'option, npm commite et pose le tag lui-même), entrée de `changelog.txt` dans le même commit.

## Documentation

- Après tout changement de comportement visible, vérifier si le `README.md` le décrit et le mettre à jour sans attendre qu'on le demande ; signaler à l'utilisateur quand la capture du Dashboard (`assets/screenshot-dashboard.png`) ne correspond plus à l'interface. Avant de proposer un merge ou de clore un jalon, relire le README contre les changements de la branche, et dire dans le compte rendu s'il a été mis à jour ou pourquoi il n'en avait pas besoin.
- Les développements sont planifiés en jalons (`docs/milestones/`, indexés par `docs/roadmap.md`). Avant de reprendre un travail, lire le jalon 🔄 de l'index ; avant d'en démarrer un, rédiger son fichier et le faire valider ; tenir ses cases et son Journal à jour dans les commits de travail.
- Avant d'ajouter, de remplacer ou de retirer une dépendance structurante : lire `docs/stack.md` avec Read, ce qui charge aussi sa convention (`docs/project-docs-conventions.md`).

## Conventions de développement

### Vocabulaire technique

Dans les échanges avec l'utilisateur et dans la documentation interne (`CLAUDE.md`, `.claude/rules/`, `docs/`, jalons), les concepts clés du code se nomment par leur terme anglais, sans traduction : « value object » et non « objet-valeur », de même pour « entity », « aggregate », « bounded context », « repository », « middleware », « hook », « query key », etc. Les phrases restent en français.

- La documentation existante s'aligne au fil de ses modifications, sans réécriture d'ensemble.
- Le README et le `changelog.txt` ne sont pas concernés : ils s'adressent à l'utilisateur du produit, en français et sans jargon interne (voir `docs/readme.md`).

### TDD (Test Driven Development)

Tout changement de comportement suit le TDD, décrit dans un fichier générique partagé entre projets (spécificités de chaque paquet dans sa règle) :

@docs/tdd.md

- Test de caractérisation (sur du code existant, donc vert d'emblée) : son rouge se prouve par une mutation temporaire du code testé, lancée et montrée, puis annulée sans être commitée. Une mutation qui survit révèle un test trop faible : le renforcer.

### Relecture du code

L'utilisateur relit le code selon son risque, comme en équipe professionnelle : le travail avance par lots relisibles, et l'attention se concentre là où une erreur coûte cher.

- Trois niveaux, fixés pour chaque phase dans le fichier du jalon (le plus élevé l'emporte quand une phase en mélange plusieurs) :
  - **critique** : domaine et shared kernel d'`apps/api`, adapters SQL et migrations, authentification et isolation entre commerçants, contrat `@salespulse/contracts`, règle d'imports. Point d'arrêt à chaque commit : test rouge montré, puis diff du code, validation de l'utilisateur avant de proposer le commit ;
  - **standard** : use cases, routes API, hooks, composants, générateurs. Point d'arrêt en fin de phase : l'utilisateur relit les tests (la spécification) et survole le code. Le découpage et les messages des commits de la phase sont proposés ensemble, et créés sur une seule confirmation ;
  - **léger** : styles, libellés, configuration, outillage, documentation interne. Relu à la pull request.
- Chaque compte rendu de relecture signale les choix non évidents et les points d'hésitation, pour orienter la lecture.
- Seuils indicatifs : moins de **300 lignes de code de production par commit** et moins de **800 lignes par pull request, tests compris**. La documentation, `package-lock.json` et les fichiers générés ne comptent pas.
- Un lot qui menace de dépasser se découpe (commit, phase ou jalon) : le signaler avant de continuer, plutôt qu'après.
- Avant de passer une pull request en « prête », lancer `/code-review` sur la branche et corriger ce qui en ressort, ou expliquer pourquoi un point est écarté.
- Une pull request qui touche une zone de relecture critique passe aussi par `/security-audit` (skill générique du projet, lecture seule, rapport dans le terminal) : les correctifs sont choisis avec l'utilisateur d'après le rapport. `/security-audit full` audite tout le dépôt, à la clôture d'un jalon de relecture critique. Le skill rattache ses constats aux principes de sécurité de `docs/vision.md` (P11, P12, P15 à P18, P20, et P21 pour les erreurs remontées).
- La pull request est la relecture d'ensemble, faite par l'utilisateur avant le merge. Sa description dit ce qui change, pourquoi, comment le vérifier, et où porter l'attention.
