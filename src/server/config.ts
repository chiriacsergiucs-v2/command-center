import path from 'node:path';

export const config = {
  dataDir: path.resolve(process.env.DATA_DIR ?? 'data'),
  port: Number(process.env.PORT ?? 3000),
  secureCookies: process.env.SECURE_COOKIES === '1',
  migrationsDir: path.resolve(process.env.MIGRATIONS_DIR ?? 'migrations'),
  webDir: path.resolve(process.env.WEB_DIR ?? 'dist/web'),
};
