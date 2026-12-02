import { describe, expect, it } from 'vitest';

import { ConfigError, loadConfig } from './config';

const DATABASE_URL = 'postgres://salespulse:salespulse@127.0.0.1:5432/salespulse';

// Variables minimales d'une configuration valide : DATABASE_URL n'a pas de valeur par défaut
// (jalon 013, D6).
const REQUIRED = { DATABASE_URL };

// ConfigError levée par loadConfig(env) ; échoue si rien n'est levé ou si l'erreur est d'un
// autre type.
function configErrorOf(env: Record<string, string | undefined>): ConfigError {
    try {
        loadConfig(env);
    } catch (error) {
        if (error instanceof ConfigError) {
            return error;
        }
        throw error;
    }
    throw new Error('ConfigError attendue, rien n’a été levé');
}

describe('loadConfig', () => {
    it('applique les valeurs par défaut quand seule DATABASE_URL est définie', () => {
        expect(loadConfig(REQUIRED)).toEqual({
            port: 3000,
            nodeEnv: 'production',
            logLevel: 'info',
            databaseUrl: DATABASE_URL,
        });
    });

    it('démarre en production sans NODE_ENV : un oubli ne lance pas Next.js en développement', () => {
        expect(loadConfig({ ...REQUIRED, PORT: '8080' }).nodeEnv).toBe('production');
    });

    it('lit PORT, NODE_ENV, LOG_LEVEL et DATABASE_URL', () => {
        expect(
            loadConfig({ ...REQUIRED, PORT: '8080', NODE_ENV: 'development', LOG_LEVEL: 'debug' }),
        ).toEqual({
            port: 8080,
            nodeEnv: 'development',
            logLevel: 'debug',
            databaseUrl: DATABASE_URL,
        });
    });

    it('accepte les ports 1 et 65535, bornes comprises', () => {
        expect(loadConfig({ ...REQUIRED, PORT: '1' }).port).toBe(1);
        expect(loadConfig({ ...REQUIRED, PORT: '65535' }).port).toBe(65535);
    });

    it.each(['development', 'production', 'test'])('accepte NODE_ENV %s', (nodeEnv) => {
        expect(loadConfig({ ...REQUIRED, NODE_ENV: nodeEnv }).nodeEnv).toBe(nodeEnv);
    });

    it.each(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])(
        'accepte LOG_LEVEL %s',
        (logLevel) => {
            expect(loadConfig({ ...REQUIRED, LOG_LEVEL: logLevel }).logLevel).toBe(logLevel);
        },
    );

    it('ignore les autres variables d’environnement', () => {
        expect(loadConfig({ ...REQUIRED, HOME: '/home/app', TZ: 'Europe/Paris' })).toEqual(
            loadConfig(REQUIRED),
        );
    });

    it.each(['0', '65536', '-1', '3000.5', 'abc', '', ' 3000', '0x10', '3e3'])(
        'refuse PORT « %s »',
        (port) => {
            expect(configErrorOf({ ...REQUIRED, PORT: port }).variables).toEqual(['PORT']);
        },
    );

    it.each(['staging', 'Production', ''])('refuse NODE_ENV « %s »', (nodeEnv) => {
        expect(configErrorOf({ ...REQUIRED, NODE_ENV: nodeEnv }).variables).toEqual(['NODE_ENV']);
    });

    it.each(['verbose', 'INFO', ''])('refuse LOG_LEVEL « %s »', (logLevel) => {
        expect(configErrorOf({ ...REQUIRED, LOG_LEVEL: logLevel }).variables).toEqual(['LOG_LEVEL']);
    });

    it('nomme toutes les variables invalides à la fois, dans le message comme dans la liste', () => {
        const error = configErrorOf({ PORT: 'abc', NODE_ENV: 'staging', LOG_LEVEL: 'verbose' });

        expect(error.variables).toEqual(['PORT', 'NODE_ENV', 'LOG_LEVEL', 'DATABASE_URL']);
        expect(error.message).toContain('PORT');
        expect(error.message).toContain('NODE_ENV');
        expect(error.message).toContain('LOG_LEVEL');
        expect(error.message).toContain('DATABASE_URL');
    });

    it('ne recopie pas la valeur refusée, qui pourrait être un secret', () => {
        const error = configErrorOf({
            PORT: 's3cr3t-port',
            LOG_LEVEL: 's3cr3t-level',
            DATABASE_URL: 'mysql://salespulse:s3cr3t-password@127.0.0.1:3306/salespulse',
        });

        expect(error.message).not.toContain('s3cr3t');
        expect(JSON.stringify(error)).not.toContain('s3cr3t');
        expect(error.cause).toBeUndefined();
    });

    describe('DATABASE_URL (jalon 013, D6)', () => {
        it('est obligatoire, sans valeur par défaut', () => {
            expect(configErrorOf({}).variables).toEqual(['DATABASE_URL']);
        });

        it.each([
            'postgres://salespulse:salespulse@127.0.0.1:5432/salespulse',
            'postgresql://salespulse:salespulse@127.0.0.1:5432/salespulse',
            'postgresql://owner:password@ep-example-123.eu-central-1.aws.neon.tech/salespulse?sslmode=require',
        ])('accepte « %s »', (databaseUrl) => {
            expect(loadConfig({ DATABASE_URL: databaseUrl }).databaseUrl).toBe(databaseUrl);
        });

        it.each([
            '',
            'salespulse',
            '127.0.0.1:5432/salespulse',
            'mysql://salespulse:salespulse@127.0.0.1:3306/salespulse',
            'https://127.0.0.1:5432/salespulse',
            'postgres://',
            'postgres:///salespulse',
        ])('refuse « %s »', (databaseUrl) => {
            expect(configErrorOf({ DATABASE_URL: databaseUrl }).variables).toEqual([
                'DATABASE_URL',
            ]);
        });

        it('ne recopie pas une URL refusée, même malformée, qui porte le mot de passe', () => {
            const error = configErrorOf({ DATABASE_URL: 'postgres://salespulse:s3cr3t@' });

            expect(error.message).not.toContain('s3cr3t');
            expect(JSON.stringify(error)).not.toContain('s3cr3t');
        });
    });
});
