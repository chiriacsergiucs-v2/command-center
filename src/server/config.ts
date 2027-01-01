import path from 'node:path';

// Databases, backups and the master key are readable by their owner only.
process.umask(0o077);

export const config = {
  dataDir: path.resolve(process.env.DATA_DIR ?? 'data'),
  // Loopback unless told otherwise: the first visitor creates the owner account. The Docker image sets 0.0.0.0.
  host: process.env.HOST || '127.0.0.1',
  port: Number(process.env.PORT ?? 3000),
  secureCookies: process.env.SECURE_COOKIES === '1',
  // Only behind a reverse proxy that adds X-Forwarded-For: otherwise the sender chooses the address.
  trustProxy: process.env.TRUST_PROXY === '1',
  migrationsDir: path.resolve(process.env.MIGRATIONS_DIR ?? 'migrations'),
  webDir: path.resolve(process.env.WEB_DIR ?? 'dist/web'),
};
