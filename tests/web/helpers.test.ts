import type { DragEndEvent } from '@dnd-kit/core';
import { describe, expect, test } from 'vitest';
import { lifted, sortAnnouncements } from '../../src/web/dnd.js';
import { dollars, plural, readable, shortError } from '../../src/web/format.js';
import { cutNotice, pickPipeline } from '../../src/web/lists.js';

describe('drag and drop', () => {
  const names = { c_1: 'Intro', c_2: 'Rules' } as Record<string, string>;
  const said = sortAnnouncements(['c_1', 'c_2'], (id) => names[id]!);
  const event = { active: { id: 'c_1' }, over: { id: 'c_2' } } as unknown as DragEndEvent;

  test('announcements name the item and its position, never its id', () => {
    expect(said.onDragStart!(event)).toBe('Picked up Intro, position 1 of 2.');
    expect(said.onDragOver!(event)).toBe('Intro moved to position 2 of 2.');
    expect(said.onDragEnd!(event)).toBe('Intro dropped at position 2 of 2.');
    expect(said.onDragCancel!(event)).toBe('Move cancelled. Intro stays at position 1 of 2.');
  });

  test('only the dragged item is lifted', () => {
    expect(lifted(true)).toMatchObject({ position: 'relative', zIndex: 1 });
    expect(lifted(false)).toEqual({});
  });
});

test('money keeps the shown number of decimals', () => {
  expect(dollars(3, 2)).toBe('$3.00');
  expect(dollars(0.0000125, 6)).toBe('$0.000013');
  expect(dollars(1234.5, 4)).toBe('$1,234.5000');
});

test('a cut list says how many items are missing', () => {
  expect(cutNotice({ items: [1, 2], total: 2 })).toBe('');
  expect(cutNotice(null)).toBe('');
  expect(cutNotice({ items: [1, 2], total: 5 })).toBe('The list is cut at 2: 3 more items are not shown.');
});

test('a just saved pipeline is shown before the reloaded list has it', () => {
  const [first, made] = [{ id: 'a' }, { id: 'b' }];
  expect(pickPipeline([first], 'b', made)).toBe(made);
  expect(pickPipeline([first, { ...made }], 'b', made)).not.toBe(made);
  expect(pickPipeline([first], null, null)).toBe(first);
  expect(pickPipeline([first], 'gone', made)).toBe(first);
  expect(pickPipeline([first], 'new', null)).toBeNull();
  expect(pickPipeline([], null, null)).toBeNull();
});

test('counts read as singular or plural', () => {
  expect(plural(1, 'message')).toBe('1 message');
  expect(plural(0, 'claim')).toBe('0 claims');
});

test('internal action names are shown as words', () => {
  expect(readable('item.create')).toBe('Item: create');
  expect(readable('run_rule')).toBe('Run rule');
});

describe('shortError', () => {
  test('leaves a short plain message alone', () => {
    expect(shortError('API key required')).toEqual({ short: 'API key required' });
  });

  test('cuts raw validator JSON and keeps it in full', () => {
    const text = 'Model output failed validation: vendor: required [{"path":["vendor"]}]';
    expect(shortError(text)).toEqual({ short: 'Model output failed validation: vendor: required', full: text });
  });

  test('a message that is only the validator list is read out of it', () => {
    const text = JSON.stringify([{ path: ['actions', 0], message: 'Required' }], null, 2);
    expect(shortError(text)).toEqual({ short: 'actions.0: Required', full: text });
  });
});
