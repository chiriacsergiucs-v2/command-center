import { type CollectionInput, collectionSchema } from '../../shared/collections.js';
import { ruleSchema } from '../../shared/rules.js';
import { audit } from '../audit.js';
import { type Db, now } from '../db.js';
import { notFound } from '../errors.js';
import { createRule } from '../rules/store.js';
import { createCollection } from './service.js';

interface Template {
  collection: unknown;
  /** Rules that fill the collection; `slug` is the slug of the copy being created. */
  rules(slug: string, name: string): unknown[];
}

const currencies = { currencies: ['RON', 'EUR', 'USD', 'GBP'], defaultCurrency: 'RON' };
const field = (key: string, label: string, type: string, extra: object = {}) => ({ key, label, type, ...extra });
const status = (key: string, label: string, isTerminal = false) => ({ key, label, isTerminal });

const wishlist: Template = {
  collection: {
    slug: 'wishlist',
    name: 'Wishlist Validator',
    description: 'Products researched in conversations, with offers and purchase status.',
    extractionInstructions: [
      'Create one item per distinct product that was researched, compared or recommended.',
      'Set brand and model exactly as named so repeated research of one product can be consolidated.',
      'Add one offers entry per retailer price found, with price, currency, link and date. Never convert currencies; RON is the usual currency in Romania.',
      'Only record prices, links and retailers that appear in the conversation. Leave unknown fields out.',
      'Set romania_relevant to true only if the conversation shows relevance to Romania (RON prices, Romanian retailers or .ro links, Romanian-language shopping talk, or Romania mentioned); if unclear, set it to false.',
    ].join('\n'),
    dedupeKeyFields: ['brand', 'model'],
    fields: [
      field('product_name', 'Product name', 'text', { required: true }),
      field('category', 'Category', 'text'),
      field('brand', 'Brand', 'text'),
      field('model', 'Model', 'text'),
      field('price', 'Price', 'money', { options: currencies }),
      field('retailer', 'Retailer', 'text'),
      field('product_link', 'Product link', 'url'),
      field('offers', 'Offers', 'list', {
        options: {
          fields: [
            field('retailer', 'Retailer', 'text', { required: true }),
            field('price', 'Price and currency', 'money', { options: currencies }),
            field('link', 'Link', 'url'),
            field('date', 'Date', 'date'),
          ],
        },
      }),
      field('alternatives', 'Alternatives', 'long_text'),
      field('advantages', 'Advantages', 'long_text'),
      field('disadvantages', 'Disadvantages', 'long_text'),
      field('purchase_considerations', 'Purchase considerations', 'long_text'),
      field('research_date', 'Research date', 'date'),
      field('conversation_reference', 'Original conversation', 'text'),
      field('romania_relevant', 'Relevant to Romania', 'boolean'),
    ],
    statuses: [
      status('researching', 'Researching'),
      status('considering', 'Considering'),
      status('to_buy', 'To buy'),
      status('purchased', 'Purchased', true),
      status('rejected', 'Not buying', true),
    ],
  },
  rules: (slug, name) => [
    {
      name: `${name}: product research`,
      scope: 'any',
      condition: {
        type: 'semantic',
        target: { kind: 'conversation' },
        prompt:
          'Does this conversation contain product research, shopping, a product comparison or a purchase recommendation that is relevant to Romania (RON prices, Romanian retailers or .ro links, Romanian-language shopping talk, or an explicit mention of Romania)? Also answer true for product research whose relevance to Romania is unclear; answer false only if it clearly concerns another market or is not about buying a product.',
      },
      actions: [
        { kind: 'extract_entities', mode: 'ai', entityKinds: ['product', 'organisation'] },
        {
          kind: 'add_item',
          mode: 'ai',
          collection: slug,
          title: '{{title}}',
          values: { research_date: '{{date}}', conversation_reference: '{{session_ref}}' },
        },
      ],
    },
  ],
};

export const templates: Record<string, Template> = { wishlist };

export function createFromTemplate(db: Db, templateId: string, actor: string, override: { slug?: string; name?: string } = {}, seed = false): string {
  const template = Object.hasOwn(templates, templateId) ? templates[templateId] : undefined;
  if (!template) throw notFound('Template');
  const input: CollectionInput = collectionSchema.parse({ ...(template.collection as object), ...override });
  return db.transaction(() => {
    if (!override.slug) {
      const base = input.slug;
      for (let n = 2; db.prepare('SELECT 1 FROM collections WHERE slug = ?').get(input.slug); n++) input.slug = `${base}-${n}`;
    }
    const id = createCollection(db, input, seed);
    for (const definition of template.rules(input.slug, input.name)) {
      const ruleId = createRule(db, ruleSchema.parse(definition), actor);
      db.prepare('INSERT INTO collection_rules (collection_id, rule_id) VALUES (?,?)').run(id, ruleId);
    }
    audit(db, actor, 'collection.create', 'collection', id, { template: templateId });
    return id;
  })();
}

/** Runs once per database, so a wishlist the user deleted stays deleted. */
export function seedWishlist(db: Db, userId?: string): void {
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM settings WHERE key = 'seed.wishlist'").get()) return;
    if (!db.prepare("SELECT 1 FROM collections WHERE slug = 'wishlist'").get()) createFromTemplate(db, 'wishlist', userId ?? 'system', {}, true);
    db.prepare("INSERT INTO settings (key, value_plain, updated_at) VALUES ('seed.wishlist', '1', ?)").run(now());
  })();
}
