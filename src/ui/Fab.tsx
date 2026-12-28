import { Plus } from 'lucide-react';

export default function Fab({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="fab z-10 grid size-14 place-items-center rounded-full bg-accent text-inverse-text shadow-float transition hover:opacity-90 active:scale-[0.94]"
    >
      <Plus size={26} aria-hidden />
    </button>
  );
}
