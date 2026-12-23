import { createContext, lazy, Suspense, use, useCallback, useState, type ReactNode } from 'react';

export interface ToastOptions {
  title: string;
  description?: string;
  tone?: 'info' | 'success' | 'danger';
}

export interface ShownToast extends ToastOptions {
  id: number;
}

type ShowToast = (toast: ToastOptions) => void;

const ToastContext = createContext<ShowToast | null>(null);

// Lazy: Radix's Toast is fetched when the first toast is shown, not with the first page.
const ToastList = lazy(async () => ({ default: (await import('./ToastList')).ToastList }));

/**
 * Wraps the app once (src/app/Providers.tsx). A toast says that something just happened and needs no answer ("Video
 * created"); it leaves by itself after five seconds. What the user must read or act on (a failed payment, a session
 * that ended) is a `Notice` in the page, not a toast.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ShownToast[]>([]);
  const show = useCallback<ShowToast>(
    (toast) => setToasts((list) => [...list, { ...toast, id: Date.now() + Math.random() }]),
    [],
  );
  const remove = useCallback((id: number) => setToasts((list) => list.filter((t) => t.id !== id)), []);

  return (
    <ToastContext value={show}>
      {children}
      {toasts.length > 0 && (
        <Suspense fallback={null}>
          <ToastList toasts={toasts} onClose={remove} />
        </Suspense>
      )}
    </ToastContext>
  );
}

/** `const toast = useToast(); toast({ title: 'Video created', tone: 'success' })`. */
export function useToast(): ShowToast {
  const show = use(ToastContext);
  if (!show) {
    throw new Error('useToast needs a ToastProvider above it.');
  }
  return show;
}
