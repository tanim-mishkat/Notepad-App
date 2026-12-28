import { Folder, House, Settings } from 'lucide-react';
import { Link, useLocation } from 'wouter';

const TABS = [
  { label: 'Home', icon: House, href: '/', match: /^\/($|k\/|search)/ },
  { label: 'Files', icon: Folder, href: '/files', match: /^\/(files|trash)/ },
  { label: 'Settings', icon: Settings, href: '/settings', match: /^\/settings/ },
];

/** Bottom tab bar on phones, left rail from 768 px. */
export default function Nav({ hiddenOnPhone }: { hiddenOnPhone: boolean }) {
  const [location] = useLocation();

  return (
    <nav
      aria-label="Main"
      className={`fixed inset-x-0 bottom-0 z-10 border-t border-line bg-bg pb-[env(safe-area-inset-bottom)] md:sticky md:top-0 md:flex md:h-dvh md:w-18 md:shrink-0 md:flex-col md:border-t-0 md:border-r md:pt-[env(safe-area-inset-top)] ${
        hiddenOnPhone ? 'hidden' : ''
      }`}
    >
      <ul className="flex h-14 md:h-auto md:flex-col md:gap-2 md:py-3">
        {TABS.map(({ label, icon: Icon, href, match }) => {
          const current = match.test(location);
          return (
            <li key={href} className="flex-1 md:flex-none">
              <Link
                href={href}
                aria-label={label}
                title={label}
                aria-current={current ? 'page' : undefined}
                className="group flex h-14 items-center justify-center focus-visible:outline-offset-[-2px]"
              >
                <span
                  className={`grid h-9 w-14 place-items-center rounded-full transition group-active:scale-[0.94] md:w-12 ${
                    current ? 'bg-surface-2 text-text' : 'text-text-3 group-hover:text-text'
                  }`}
                >
                  <Icon size={22} aria-hidden />
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
