import { useEffect, useRef, useState, type FormEvent } from 'react';
import { isNative } from '../platform';
import Button from '../ui/Button';
import ErrorText from '../ui/ErrorText';
import Sheet from '../ui/Sheet';
import TextField from '../ui/TextField';
import { toast } from '../ui/toast';
import { useSingleFlight } from '../ui/useSingleFlight';
import { loadSync } from './syncControl';

const CODE_LENGTH = 6;
/** The auth service sends one email a minute by default. */
const RESEND_AFTER_S = 60;

type Task = 'google' | 'send' | 'resend' | 'verify';

/** One sentence for what went wrong while signing in. */
function authMessage(error: unknown, fallback: string): string {
  const { status, code } = (error ?? {}) as { status?: number; code?: string };
  if (!navigator.onLine) return 'You are offline, so connect and try again.';
  if (status === 429) return 'Too many attempts, so wait a minute and try again.';
  if (code === 'otp_expired') return 'That code is wrong or expired.';
  return fallback;
}

function SignInForm({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [busy, setBusy] = useState<Task | null>(null);
  const [error, setError] = useState('');
  const [sends, setSends] = useState(0);
  const [wait, setWait] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const once = useSingleFlight();

  // Not on opening: a phone keyboard would cover the Google button.
  useEffect(() => {
    if (sends) input.current?.focus();
  }, [step, sends]);

  useEffect(() => {
    if (!sends) return;
    // Against a deadline, since timers slow down in a background tab.
    const until = Date.now() + RESEND_AFTER_S * 1000;
    const timer = setInterval(() => {
      const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      setWait(left);
      if (!left) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [sends]);

  const run = (task: Task, fallback: string, action: () => Promise<void>) =>
    once(async () => {
      setBusy(task);
      setError('');
      try {
        await action();
      } catch (cause) {
        setError(authMessage(cause, fallback));
      }
      setBusy(null);
    });

  const google = () =>
    run('google', 'Could not open Google, so try again.', async () => {
      // Leaving the page offline would strand the app on a browser error.
      if (!navigator.onLine) throw new Error('offline');
      await (await loadSync()).signInWithGoogle(location.origin);
    });

  const send = (task: 'send' | 'resend', address: string) =>
    run(task, 'Could not send a code, so try again.', async () => {
      await (await loadSync()).signInWithEmail(address);
      setSentTo(address);
      setCode('');
      setStep('code');
      setWait(RESEND_AFTER_S);
      setSends((count) => count + 1);
    });

  const verify = (token: string) =>
    run('verify', 'Could not check that code, so try again.', async () => {
      await (await loadSync()).verifyEmailCode(sentTo, token);
      toast('Signed in.');
      onDone();
    });

  const submit = (action: () => unknown) => (event: FormEvent) => {
    event.preventDefault();
    void action();
  };

  if (step === 'email') {
    return (
      <form
        key="email"
        onSubmit={submit(() => send('send', email))}
        className="flex flex-col gap-3 p-2"
      >
        <h2 className="font-semibold">Sign in</h2>
        {!isNative && (
          <Button variant="secondary" loading={busy === 'google'} onClick={google}>
            Continue with Google
          </Button>
        )}
        <TextField
          ref={input}
          label="Email"
          type="email"
          autoComplete="email"
          placeholder="Email"
          required
          value={email}
          readOnly={!!busy}
          onChange={(event) => {
            setEmail(event.target.value);
            setError('');
          }}
        />
        {error && <ErrorText>{error}</ErrorText>}
        <Button type="submit" loading={busy === 'send'}>
          Send code
        </Button>
      </form>
    );
  }

  return (
    <form key="code" onSubmit={submit(() => verify(code))} className="flex flex-col gap-3 p-2">
      <h2 className="font-semibold">Enter code</h2>
      <p className="text-sm text-text-2 [overflow-wrap:anywhere]">Sent to {sentTo}.</p>
      <TextField
        ref={input}
        label="Code"
        inputMode="numeric"
        autoComplete="one-time-code"
        placeholder="6-digit code"
        value={code}
        error={error}
        readOnly={busy === 'verify'}
        onChange={(event) => {
          // No `maxLength`: it would cut a pasted "123 456" short before this runs.
          const next = event.target.value.replace(/\D/g, '').slice(0, CODE_LENGTH);
          setCode(next);
          setError('');
          if (next.length === CODE_LENGTH && next !== code) void verify(next);
        }}
      />
      <Button type="submit" loading={busy === 'verify'} disabled={code.length < CODE_LENGTH}>
        Sign in
      </Button>
      <div className="flex flex-wrap justify-between gap-2">
        <Button
          variant="ghost"
          disabled={!!busy}
          onClick={() => {
            setError('');
            setStep('email');
          }}
        >
          Use another email
        </Button>
        <Button
          variant="ghost"
          loading={busy === 'resend'}
          className="tabular-nums"
          disabled={wait > 0 || !!busy}
          onClick={() => send('resend', sentTo)}
        >
          {wait ? `Resend in ${wait} s` : 'Resend code'}
        </Button>
      </div>
    </form>
  );
}

interface Props {
  open: boolean;
  /** Changes on each opening; 0 before the first. */
  id: number;
  onClose: () => void;
}

export default function SignInSheet({ open, id, onClose }: Props) {
  return (
    <Sheet open={open} onClose={onClose} label="Sign in">
      {id > 0 && <SignInForm key={id} onDone={onClose} />}
    </Sheet>
  );
}
