import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { ReactNode } from 'react';
import { lifted, sortAnnouncements } from '../../dnd';
import { move } from '../collections/util';

function Entry({ id, label, render }: { id: string; label: string; render: (handle: ReactNode) => ReactNode }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id });
  const handle = (
    <button
      type="button"
      className="handle"
      ref={setActivatorNodeRef}
      {...attributes}
      {...listeners}
      aria-label={`Reorder ${label}: press space, then arrow keys`}
    >
      ⠿
    </button>
  );
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition, ...lifted(isDragging) }}>
      {render(handle)}
    </li>
  );
}

/** Drag, keyboard and button reordering within one list. */
export function SortableList<T extends { id: string }>({
  items,
  onChange,
  label,
  children,
}: {
  items: T[];
  onChange: (items: T[]) => void;
  label: (item: T, index: number) => string;
  children: (item: T, index: number, controls: ReactNode) => ReactNode;
}) {
  const sensors = useSensors(useSensor(PointerSensor), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates, scrollBehavior: 'auto' }));
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      accessibility={{
        announcements: sortAnnouncements(
          items.map((i) => i.id),
          (id) => {
            const index = items.findIndex((i) => i.id === id);
            const item = items[index];
            return item ? label(item, index) : 'item';
          },
        ),
      }}
      onDragEnd={({ active, over }) => {
        if (over && active.id !== over.id)
          onChange(
            move(
              items,
              items.findIndex((i) => i.id === active.id),
              items.findIndex((i) => i.id === over.id),
            ),
          );
      }}
    >
      <SortableContext items={items.map((i) => i.id)} strategy={verticalListSortingStrategy}>
        <ol className="sortable">
          {items.map((item, index) => (
            <Entry
              key={item.id}
              id={item.id}
              label={label(item, index)}
              render={(handle) =>
                children(
                  item,
                  index,
                  <span className="order">
                    {handle}
                    <button
                      type="button"
                      aria-label={`Move ${label(item, index)} up`}
                      disabled={index === 0}
                      onClick={() => onChange(move(items, index, index - 1))}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      aria-label={`Move ${label(item, index)} down`}
                      disabled={index === items.length - 1}
                      onClick={() => onChange(move(items, index, index + 1))}
                    >
                      ↓
                    </button>
                  </span>,
                )
              }
            />
          ))}
        </ol>
      </SortableContext>
    </DndContext>
  );
}
