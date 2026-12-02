import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { Logger } from 'pino';

// Connexion à PostgreSQL (jalon 013, D3 et D13) : une instance Kysely sur un pool pg. Sa méthode
// destroy() ferme le pool, à l'arrêt du serveur.

const { DATE, INT8 } = pg.types.builtins;

// Lecture d'un int8 (bigint, count(*)) : pg le rend en chaîne par défaut. Converti en number,
// refusé hors des entiers sûrs plutôt qu'arrondi en silence (jalon 010, D33).
function parseSafeInteger(text: string): number {
    const value = Number(text);
    if (!Number.isSafeInteger(value)) {
        throw new RangeError(`Valeur int8 hors des entiers sûrs de JavaScript : ${text}`);
    }
    return value;
}

// Conversions à la lecture (jalon 013, D7), propres à ce pool : les parseurs globaux de pg,
// partagés par tout le processus, restent intacts.
// - date : chaîne AAAA-MM-JJ telle que PostgreSQL l'envoie ; par défaut, pg construit une Date à
//   minuit dans le fuseau du processus, ce qui décale le jour local selon la machine (jalon 010,
//   D34) ;
// - timestamptz : la conversion par défaut de pg, une Date du même instant ;
// - int8 : number, refusé hors des entiers sûrs.
const types: pg.CustomTypesConfig = {
    getTypeParser: (oid: number, format?: 'text' | 'binary') => {
        if (oid === DATE) {
            return (text: string) => text;
        }
        if (oid === INT8) {
            return parseSafeInteger;
        }
        return pg.types.getTypeParser(oid, format);
    },
};

// Délai d'obtention d'une connexion : ouverture d'une nouvelle, ou attente d'une libre quand le
// pool est plein. Par défaut, pg attend sans fin une base qui ne répond pas. Assez long pour le
// réveil d'une base Neon en veille, assez court pour qu'une panne se voie : au démarrage, une
// ligne fatal et le code 1 (jalon 013, D5) ; en fonctionnement, une requête en erreur.
const CONNECTION_TIMEOUT_MILLIS = 10_000;

export function createDatabase<DB>(url: string, logger: Logger): Kysely<DB> {
    const pool = new pg.Pool({
        connectionString: url,
        types,
        connectionTimeoutMillis: CONNECTION_TIMEOUT_MILLIS,
    });

    // Connexion coupée (redémarrage de la base, réseau, mise en veille côté Neon) : pg émet
    // `error` sur le client, et sans écouteur cet événement arrêterait le processus. pg-pool
    // n'écoute le client que lorsqu'il est inactif, et retire son écouteur le temps du prêt
    // (transaction en cours entre deux requêtes) ; Kysely n'en pose aucun. Chaque client reçoit
    // donc le sien à sa création : la requête ou la transaction en cours est rejetée, le pool
    // retire le client et en ouvrira un autre. Seuls le code et le message de PostgreSQL sont
    // journalisés, jamais l'erreur entière : pg-pool y attache le client (`error.client`), dont le
    // sérialiseur de pino recopierait l'hôte, l'utilisateur, la base et toute la configuration.
    pool.on('connect', (client) => {
        // Une connexion prêtée émet deux erreurs : celle de PostgreSQL, puis la fin du socket.
        // Une seule ligne par connexion perdue ; l'écouteur reste branché pour la seconde.
        let lost = false;
        client.on('error', (error: Error & { code?: string }) => {
            if (lost) {
                return;
            }
            lost = true;
            logger.error(
                { code: error.code, reason: error.message },
                'Connexion à PostgreSQL perdue',
            );
        });
    });
    // Pour un client inactif, pg-pool relaie aussi l'erreur sur le pool : déjà journalisée par
    // l'écouteur du client, elle n'a besoin ici que d'un écouteur pour ne pas arrêter le processus.
    pool.on('error', () => {});

    return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}
