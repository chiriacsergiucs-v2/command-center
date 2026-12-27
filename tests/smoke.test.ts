import { expect, test } from 'vitest';
import { testApp } from './helpers.js';

test('the application starts, signs in the owner and seeds the wishlist', async () => {
  const { call } = await testApp();
  const collections = await call('/api/collections');
  expect(collections.status).toBe(200);
  expect(collections.body.collections.map((c: { slug: string }) => c.slug)).toEqual(['wishlist']);
});
