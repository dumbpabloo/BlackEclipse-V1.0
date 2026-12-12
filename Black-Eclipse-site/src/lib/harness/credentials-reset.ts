// ─── Credential-fix reset ────────────────────────────────────────────────────
// The model runtime parks a credential after a failure: a short cooldown for a
// 402/429, an hour for a refused 401/403. Saving, clearing or reconnecting a key
// is the operator FIXING that credential, so the park must die with it —
// otherwise the app keeps answering "all credentials for this provider are
// cooling (next key available in 3000s)" (or keeps using a rejected key) long
// after the cause was removed. Best-effort by design: a runtime that is
// restarting must never fail the save.

import { resetCredentialCooldowns } from "@/lib/harness/clients/model-runtime-client";

export async function clearParkedCredentials(): Promise<void> {
  try {
    await resetCredentialCooldowns();
  } catch {
    /* the saved key still applies; a restart clears the pool */
  }
}
