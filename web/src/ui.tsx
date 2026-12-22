import type { ComponentChildren, JSX } from 'preact';
import { useCallback, useEffect, useId, useRef, useState } from 'preact/hooks';
import { ApiError } from './api.ts';
import { fill, t } from './i18n.ts';

export function errorText(error: unknown): string {
  if (error instanceof ApiError) return t.errors[error.code] ?? fill(t.unknownError, { message: error.message || error.code });
  return fill(t.unknownError, { message: error instanceof Error ? error.message : String(error) });
}

type ButtonProps = JSX.IntrinsicElements['button'] & { kind?: 'primary' | 'plain' | 'danger'; busy?: boolean };
export function Button({ kind = 'plain', busy, disabled, children, class: extra, ...rest }: ButtonProps) {
  return <button type="button" class={`button ${kind} ${extra ?? ''}`} disabled={disabled || busy} aria-busy={busy} {...rest}>{children}</button>;
}

interface FieldProps {
  label: string;
  value: string;
  onInput: (value: string) => void;
  hint?: ComponentChildren;
  error?: string | null;
  type?: string;
  placeholder?: string;
  autocomplete?: string;
  disabled?: boolean;
  required?: boolean;
  inputMode?: 'numeric' | 'url' | 'email';
  autofocus?: boolean;
  minLength?: number;
}

export function Field({ label, value, onInput, hint, error, ...input }: FieldProps) {
  const id = useId();
  return (
    <div class="field">
      <label for={id}>{label}</label>
      <input id={id} value={value} onInput={(e) => onInput(e.currentTarget.value)} aria-invalid={error ? true : undefined}
        aria-describedby={hint || error ? `${id}-hint` : undefined} spellcheck={false} autocapitalize="off" {...(input as object)} />
      {error || hint ? <p id={`${id}-hint`} class={error ? 'hint wrong' : 'hint'}>{error ?? hint}</p> : null}
    </div>
  );
}

/** A certificate or a key: pasted, or read from a file. */
export function PemField({ label, value, onInput, accept, hint, error, placeholder, disabled }: {
  label: string; value: string; onInput: (value: string) => void; accept: string; hint?: ComponentChildren; error?: string | null; placeholder?: string; disabled?: boolean;
}) {
  const id = useId();
  const file = useRef<HTMLInputElement>(null);
  return (
    <div class="field">
      <div class="line">
        <label for={id}>{label}</label>
        <Button disabled={disabled} onClick={() => file.current?.click()}>{t.chooseFile}</Button>
      </div>
      <textarea id={id} rows={value ? 6 : 2} value={value} disabled={disabled} placeholder={placeholder} spellcheck={false} autocomplete="off" autocapitalize="off"
        aria-invalid={error ? true : undefined} aria-describedby={hint || error ? `${id}-hint` : undefined} onInput={(e) => onInput(e.currentTarget.value)} />
      <input ref={file} type="file" accept={accept} hidden onChange={(e) => {
        const chosen = e.currentTarget.files?.[0];
        e.currentTarget.value = '';
        // Certificates weigh a few kilobytes: anything bigger was picked by mistake.
        if (chosen) void chosen.slice(0, 40_000).text().then(onInput);
      }} />
      {error || hint ? <p id={`${id}-hint`} class={error ? 'hint wrong' : 'hint'}>{error ?? hint}</p> : null}
    </div>
  );
}

export function Select<T extends string>({ label, value, options, onChange, disabled, hint }: {
  label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void; disabled?: boolean; hint?: ComponentChildren;
}) {
  const id = useId();
  return (
    <div class="field">
      <label for={id}>{label}</label>
      <select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.currentTarget.value as T)}>
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
      {hint ? <p class="hint">{hint}</p> : null}
    </div>
  );
}

export function Switch({ label, checked, onChange, hint, disabled }: {
  label: string; checked: boolean; onChange: (checked: boolean) => void; hint?: ComponentChildren; disabled?: boolean;
}) {
  const id = useId();
  return (
    <div class="switch">
      <div>
        <label for={id}>{label}</label>
        {hint ? <p id={`${id}-hint`} class="hint">{hint}</p> : null}
      </div>
      <input id={id} type="checkbox" role="switch" checked={checked} disabled={disabled} aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(e) => onChange(e.currentTarget.checked)} />
    </div>
  );
}

export function Group({ title, note, children }: { title?: string; note?: ComponentChildren; children: ComponentChildren }) {
  return (
    <section class="group">
      {title ? <h2>{title}</h2> : null}
      <div class="rows">{children}</div>
      {note ? <p class="note">{note}</p> : null}
    </section>
  );
}

export function Notice({ tone, children }: { tone: 'good' | 'wrong' | 'info'; children: ComponentChildren }) {
  return <p class={`notice ${tone}`} role={tone === 'wrong' ? 'alert' : 'status'}>{children}</p>;
}

export function Loading() {
  return <p class="loading" role="status">{t.loading}</p>;
}

export function Copyable({ value, label }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Without HTTPS browsers have no clipboard: select the text so it can be copied by hand.
      field.current?.select();
    }
  };
  return (
    <div class="copyable">
      <input ref={field} readOnly value={value} aria-label={label ?? value} onFocus={(e) => e.currentTarget.select()} />
      <Button onClick={() => void copy()}>{copied ? t.copied : t.copy}</Button>
    </div>
  );
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ComponentChildren }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={id} onClose={onClose} onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <div class="dialog">
        <h2 id={id}>{title}</h2>
        {children}
      </div>
    </dialog>
  );
}

export function Confirm({ title, body, action, onConfirm, onClose }: { title: string; body: string; action: string; onConfirm: () => Promise<unknown>; onClose: () => void }) {
  const task = useTask();
  return (
    <Dialog title={title} onClose={onClose}>
      <p>{body}</p>
      {task.error ? <Notice tone="wrong">{task.error}</Notice> : null}
      <div class="actions">
        <Button onClick={onClose}>{t.cancel}</Button>
        <Button kind="danger" busy={task.busy} onClick={() => void task.run(onConfirm).then((ok) => ok && onClose())}>{action}</Button>
      </div>
    </Dialog>
  );
}

/** Runs one action at a time and keeps its error in words. */
export function useTask() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (action: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run, setError };
}

export function useData<T>(load: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const turn = ++latest.current;
    try {
      const value = await load();
      if (turn === latest.current) { setData(value); setError(null); }
    } catch (e) {
      if (turn === latest.current) setError(errorText(e));
    }
  }, deps);
  useEffect(() => { void reload(); }, [reload]);
  return { data, error, reload, setData };
}

export function Failure({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div class="empty">
      <Notice tone="wrong">{message}</Notice>
      <Button onClick={onRetry}>{t.retry}</Button>
    </div>
  );
}

const ICONS = {
  flights: 'M12 2.5c.9 0 1.4 1.3 1.4 2.9v4l7.1 4.3v2l-7.1-2.1-.3 4 2.4 1.8v1.4L12 19.9l-3.5.9v-1.4l2.4-1.8-.3-4-7.1 2.1v-2l7.1-4.3v-4c0-1.6.5-2.9 1.4-2.9z',
  statistics: 'M4 20V11h3.500v9zM10.250 20V4h3.500v16zM16.500 20v-6.500H20V20z',
  phones: 'M8 2.500h8A2 2 0 0 1 18 4.500v15a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2zm0 2v12h8v-12zm3 13.500v1.500h2V18z',
  settings: 'M4 6h8.200a3 3 0 0 1 5.600 0H20v2h-2.200a3 3 0 0 1-5.600 0H4zm0 10h2.200a3 3 0 0 1 5.600 0H20v2h-8.200a3 3 0 0 1-5.600 0H4z',
  play: 'M7 4.500v15l12.500-7.500z',
  pause: 'M6.500 5h4v14h-4zM13.500 5h4v14h-4z',
  back: 'M15.500 4.500 8 12l7.500 7.500-1.600 1.500-9-9 9-9z',
  plus: 'M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z',
  minus: 'M5 11h14v2H5z',
  globe: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zm0 2c-1 0-2.300 2.200-2.700 6h5.400C14.300 7.200 13 5 12 5zM7.300 11c.2-2 .6-3.700 1.300-5A7 7 0 0 0 5.100 11zm9.400 0h2.200a7 7 0 0 0-3.500-5c.7 1.300 1.100 3 1.300 5zM5.100 13a7 7 0 0 0 3.500 5c-.7-1.300-1.100-3-1.300-5zm4.200 0c.4 3.800 1.700 6 2.700 6s2.300-2.200 2.700-6zm7.400 0c-.2 2-.6 3.700-1.300 5a7 7 0 0 0 3.500-5z',
} as const;
export function Icon({ name }: { name: keyof typeof ICONS }) {
  return <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d={ICONS[name]} /></svg>;
}
