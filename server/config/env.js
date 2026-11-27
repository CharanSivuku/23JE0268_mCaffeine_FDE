// Central place to read environment variables. Nothing secret is hard-coded here.
const nodeEnv = process.env.NODE_ENV || 'development';

export const config = {
  nodeEnv,
  isProduction: nodeEnv === 'production' || process.env.VERCEL_ENV === 'production',
  // Vercel always serves over HTTPS; locally we run on plain http://localhost.
  secureCookies: Boolean(process.env.VERCEL) || nodeEnv === 'production',
  port: Number(process.env.PORT) || 3001,

  mongodbUri: process.env.MONGODB_URI || '',
  mongodbDbName: process.env.MONGODB_DB_NAME || undefined,

  jwtSecret: process.env.JWT_SECRET || '',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '8h',
  bcryptRounds: Number(process.env.BCRYPT_ROUNDS) || 12,
  sessionCookieName: 'pep_session',
};

// Fail closed: auth refuses to work with a missing or weak signing secret.
export function getJwtSecret() {
  if (!config.jwtSecret || config.jwtSecret.length < 32) {
    throw new Error('JWT_SECRET is missing or shorter than 32 characters');
  }
  return config.jwtSecret;
}
