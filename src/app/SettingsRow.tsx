import type { LucideIcon } from 'lucide-react';

interface Props {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
}

export default function SettingsRow({ label, icon: Icon, onClick }: Props) {
  return (
    <li className="border-b border-line">
      <button
        type="button"
        onClick={onClick}
        className="flex min-h-14 w-full items-center justify-between gap-4 px-4 text-left hover:bg-surface-2 focus-visible:outline-offset-[-2px] active:bg-surface-2"
      >
        {label}
        <Icon size={20} className="text-text-3" aria-hidden />
      </button>
    </li>
  );
}
