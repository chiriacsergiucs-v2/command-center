import type { Announcements, UniqueIdentifier } from '@dnd-kit/core';
import type { CSSProperties } from 'react';

/** Screen reader messages for a sortable list: names and positions instead of the library's raw ids. */
export function sortAnnouncements(ids: string[], nameOf: (id: string) => string): Announcements {
  const name = (id: UniqueIdentifier) => nameOf(String(id));
  const at = (id: UniqueIdentifier) => `position ${ids.indexOf(String(id)) + 1} of ${ids.length}`;
  return {
    onDragStart: ({ active }) => `Picked up ${name(active.id)}, ${at(active.id)}.`,
    onDragOver: ({ active, over }) => (over ? `${name(active.id)} moved to ${at(over.id)}.` : `${name(active.id)} is outside the list.`),
    onDragEnd: ({ active, over }) => (over ? `${name(active.id)} dropped at ${at(over.id)}.` : `${name(active.id)} dropped.`),
    onDragCancel: ({ active }) => `Move cancelled. ${name(active.id)} stays at ${at(active.id)}.`,
  };
}

/** Paints the dragged item above its siblings. */
export const lifted = (dragging: boolean): CSSProperties => (dragging ? { position: 'relative', zIndex: 1, background: 'Canvas' } : {});
