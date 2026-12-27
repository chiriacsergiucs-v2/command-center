import { z } from 'zod';

// The content security policy forbids eval, so stop zod from probing for it.
// Imported first: schemas are built while the other modules load.
z.config({ jitless: true });
