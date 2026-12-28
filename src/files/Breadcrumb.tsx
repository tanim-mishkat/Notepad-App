import { ChevronRight } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link } from 'wouter';
import type { Item } from '../db';

/** Root to current folder. Where space is tight only the current folder shows. */
export default function Breadcrumb({ path }: { path: Item[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const current = path.at(-1);

  useEffect(() => {
    if (ref.current) ref.current.scrollLeft = ref.current.scrollWidth;
  }, [path]);

  const crumbs = [
    { id: 'root', name: 'Files', href: '/files' },
    ...path.slice(0, -1).map(({ id, name }) => ({ id, name, href: `/files/${id}` })),
  ];

  return (
    <nav aria-label="Breadcrumb" className="@container">
      <div className="flex items-center whitespace-nowrap">
        <div
          ref={ref}
          className="hidden min-w-0 overflow-x-auto [scrollbar-width:none] @min-[12rem]:flex"
        >
          {crumbs.map((crumb) => (
            <span key={crumb.id} className="flex shrink-0 items-center text-text-3">
              <Link
                href={crumb.href}
                className="flex min-h-11 max-w-40 items-center rounded-lg px-1 text-sm hover:text-text focus-visible:outline-offset-[-2px]"
              >
                <span className="truncate">{crumb.name}</span>
              </Link>
              <ChevronRight size={16} aria-hidden />
            </span>
          ))}
        </div>
        <h1
          title={current?.name}
          className="min-w-0 truncate px-1 text-base font-semibold @min-[12rem]:max-w-2/3 @min-[12rem]:shrink-0"
        >
          {current?.name}
        </h1>
      </div>
    </nav>
  );
}
