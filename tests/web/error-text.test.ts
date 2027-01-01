import { expect, test } from 'vitest';
import { ApiError } from '../../src/web/api.js';
import { errorText } from '../../src/web/pages/collections/util.js';

test('a refused save shows each field the server named under its message', () => {
  expect(errorText(new ApiError(422, 'Invalid input', ['fields.0.key: Required']))).toBe('Invalid input\nfields.0.key: Required');
  expect(errorText(new Error('Offline'))).toBe('Offline');
});
