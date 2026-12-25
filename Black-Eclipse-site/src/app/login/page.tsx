// Sign-in / first-run setup — the UI behind the `HARNESS_AUTH=required` gate
// (see docs/harness/authentication.md). Standalone SPA route outside the app shell.
import { LoginForm } from './login-form';

export default function LoginPage() {
  return (
    <div className="app-page-bg flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
      <LoginForm />
    </div>
  );
}
