// Minilytics tracker (only present on minilytics.app; always call with optional chaining).
interface Window {
  /** The answer to /api/auth/me, asked for by index.html before the app has loaded. */
  mlMe?: Promise<import('./lib/api').Me | null>;
  minilytics?: ((cmd: 'goal' | 'identify' | 'pageview', a?: any, b?: any) => void) & {
    q?: unknown[];
    attribution?: () => { ml_visitor_id?: string; ml_session_id?: string };
  };
}
