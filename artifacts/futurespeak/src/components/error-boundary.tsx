import {
  Component,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type ErrorInfo,
  type ReactNode,
} from 'react';

export interface ErrorFallbackProps {
  error: Error;
  resetError: () => void;
}

interface ErrorBoundaryProps {
  children: ReactNode;
  FallbackComponent?: ComponentType<ErrorFallbackProps>;
  /** Changing this clears a caught error. Pass the route to recover on navigation. */
  resetKey?: unknown;
}

interface ErrorBoundaryState {
  error: Error | null;
}

function toError(value: unknown): Error {
  if (value instanceof Error) return value;
  if (typeof value === 'string') return new Error(value);
  try {
    return new Error(JSON.stringify(value));
  } catch {
    return new Error(String(value));
  }
}

/** Known dynamic-import / chunk / CSS-preload failure signatures across engines. */
const CHUNK_PATTERNS = [
  /Failed to fetch dynamically imported module/i, // Chrome / Edge
  /error loading dynamically imported module/i, // Firefox
  /Importing a module script failed/i, // Safari
  /Unable to preload CSS/i, // Vite CSS preload
  /Loading (CSS )?chunk [\w-]+ failed/i, // webpack-style
  /ChunkLoadError/i,
  /Failed to load module script/i,
  /'text\/html' is not a valid JavaScript MIME type/i,
];

export function isChunkLoadError(error: Error): boolean {
  const text = `${error.name} ${error.message}`;
  return CHUNK_PATTERNS.some((re) => re.test(text));
}

function useOnline(): boolean {
  const [online, setOnline] = useState(
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

/** Reloads the exact current URL (path, query incl. returnTo, and hash). Storage is untouched. */
function reloadPage(): void {
  window.location.reload();
}

const HOME_HREF = import.meta.env.BASE_URL || '/';

function DefaultFallback({ error, resetError }: ErrorFallbackProps) {
  const chunk = isChunkLoadError(error);
  const online = useOnline();
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const title = chunk
    ? 'This page could not be loaded'
    : 'Something went wrong on this page';
  const body = chunk
    ? online
      ? 'Part of the site could not be downloaded, usually because the connection dropped or the site was just updated. Reloading this page fetches it again. Unsent drafts saved in this browser are kept.'
      : 'You appear to be offline, so part of the site could not be downloaded. Reconnect, then reload this page. Unsent drafts saved in this browser are kept.'
    : 'An unexpected error stopped this page from displaying. You can try again, reload the page, or go to the home page. Unsent drafts saved in this browser are kept.';

  return (
    <div className="min-h-[60dvh] w-full flex items-center justify-center px-4 py-12">
      <div
        role="alert"
        className="panel w-full max-w-lg p-6 sm:p-8 flex flex-col gap-4 items-start border-destructive/40"
        data-testid="error-boundary"
      >
        <p className="kicker !text-destructive">
          {chunk ? 'Connection problem' : 'Error'}
        </p>
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="font-display text-2xl sm:text-3xl font-semibold leading-tight"
        >
          {title}
        </h1>
        <p className="text-muted-foreground">{body}</p>
        {chunk && !online && (
          <p className="meta" role="status" data-testid="text-offline">
            Status: offline. Reload will work once you are back online.
          </p>
        )}
        {import.meta.env.DEV ? (
          <pre className="w-full max-w-full overflow-x-auto rounded bg-muted p-3 text-left text-xs">
            {error.message || String(error)}
          </pre>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {chunk ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={reloadPage}
              data-testid="button-reload-page"
            >
              Reload this page
            </button>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-primary"
                onClick={resetError}
                data-testid="button-try-again"
              >
                Try again
              </button>
              <button
                type="button"
                className="btn btn-outline"
                onClick={reloadPage}
                data-testid="button-reload-page"
              >
                Reload this page
              </button>
            </>
          )}
          <a href={HOME_HREF} className="btn btn-ghost" data-testid="link-error-home">
            Go to home page
          </a>
        </div>
      </div>
    </div>
  );
}

export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error: toError(error) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    if (import.meta.env.DEV) {
      console.error('ErrorBoundary caught an error:', toError(error), info.componentStack);
    } else {
      const e = toError(error);
      console.error(
        isChunkLoadError(e)
          ? 'A page resource failed to load.'
          : 'A page error occurred.',
      );
    }
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.error !== null && prevProps.resetKey !== this.props.resetKey) {
      this.resetError();
    }
  }

  resetError = (): void => {
    this.setState({ error: null });
  };

  render(): ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;
    const Fallback = this.props.FallbackComponent ?? DefaultFallback;
    return <Fallback error={error} resetError={this.resetError} />;
  }
}
