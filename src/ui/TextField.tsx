import { useId, type InputHTMLAttributes, type Ref } from 'react';
import ErrorText from './ErrorText';

type Props = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  error?: string;
  ref?: Ref<HTMLInputElement>;
};

export default function TextField({ label, error, className = '', ...rest }: Props) {
  const errorId = useId();
  return (
    <div className={className}>
      <input
        aria-label={label}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        className="h-11 w-full rounded-xl border border-transparent bg-surface-2 px-3 text-base transition hover:border-line disabled:opacity-40 aria-invalid:border-text-3"
        {...rest}
      />
      {error && (
        <ErrorText id={errorId} className="mt-1">
          {error}
        </ErrorText>
      )}
    </div>
  );
}
