import Button from '../ui/Button';

interface Props {
  title: string;
  message?: string;
  loading?: boolean;
  confirmLabel: string;
  /** Red unless nothing is lost by confirming. */
  variant?: 'primary' | 'danger';
  onConfirm: () => void;
  onCancel: () => void;
}

export default function Confirm({
  title,
  message,
  loading,
  confirmLabel,
  variant = 'danger',
  onConfirm,
  onCancel,
}: Props) {
  return (
    <div className="p-2">
      <h2 className="px-1 pt-1 pb-4 font-semibold [overflow-wrap:anywhere]">{title}</h2>
      {message && <p className="px-1 pb-4 text-sm text-text-2">{message}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" disabled={loading} onClick={onCancel}>
          Cancel
        </Button>
        <Button variant={variant} loading={loading} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </div>
    </div>
  );
}
