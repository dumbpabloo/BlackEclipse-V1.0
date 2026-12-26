"use client";

// The broker connection form. Extracted from the dialog so the shell stays
// readable and under the source size budget.
//
// The broker-type list is the registry's own (`/trading/brokers`), not a
// hardcoded four: any declared kind can be connected here, and the credential /
// endpoint fields follow that kind's auth style.

import { Handshake, Loader2 } from "@/lib/icons";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { BROKER_RESPONSIBILITY_NOTICE } from "@/lib/legal/disclosure";
import {
  credentialSpec,
  isBridgeKind,
  isPaperKind,
} from "@/lib/harness/broker-credentials";
import type { BrokerKind } from "@/lib/harness/clients/trading-client";
import { CcxtExchangePicker } from "@/components/layout/ccxt-exchange-picker";

export type BrokerKindId = string;

export const inputClass =
  "w-full rounded-xl border border-border/40 bg-transparent px-2.5 py-1.5 text-xs text-foreground focus:border-primary/40 focus:outline-none";

export function ConnectionForm({
  kind,
  setKind,
  kinds,
  allowKindChange,
  label,
  setLabel,
  mode,
  setMode,
  terminalPath,
  setTerminalPath,
  login,
  setLogin,
  server,
  setServer,
  password,
  setPassword,
  passwordSaved = false,
  clientId,
  setClientId,
  credentialParts,
  setCredentialPart,
  credentialSaved = false,
  bridgeUrl,
  setBridgeUrl,
  bridgeSecretRef,
  setBridgeSecretRef,
  baseUrl,
  setBaseUrl,
  dataUrl,
  setDataUrl,
  credentialRef,
  setCredentialRef,
  brokerAccountId,
  setBrokerAccountId,
  quoteAsset,
  setQuoteAsset,
  exchangeId = "",
  setExchangeId,
  defaultType = "spot",
  setDefaultType,
  sandbox = false,
  setSandbox,
  magic,
  setMagic,
  maxMargin,
  setMaxMargin,
  busy,
  onSubmit,
  submitLabel,
  compact = false,
}: {
  kind: BrokerKindId;
  setKind: (value: BrokerKindId) => void;
  kinds: BrokerKind[];
  allowKindChange: boolean;
  label: string;
  setLabel: (value: string) => void;
  mode: "demo" | "live";
  setMode: (value: "demo" | "live") => void;
  terminalPath: string;
  setTerminalPath: (value: string) => void;
  login: string;
  setLogin: (value: string) => void;
  server: string;
  setServer: (value: string) => void;
  password: string;
  setPassword: (value: string) => void;
  passwordSaved?: boolean;
  clientId: string;
  setClientId: (value: string) => void;
  credentialParts: Record<string, string>;
  setCredentialPart: (key: string, value: string) => void;
  credentialSaved?: boolean;
  bridgeUrl: string;
  setBridgeUrl: (value: string) => void;
  bridgeSecretRef: string;
  setBridgeSecretRef: (value: string) => void;
  baseUrl: string;
  setBaseUrl: (value: string) => void;
  dataUrl: string;
  setDataUrl: (value: string) => void;
  credentialRef: string;
  setCredentialRef: (value: string) => void;
  brokerAccountId: string;
  setBrokerAccountId: (value: string) => void;
  quoteAsset: string;
  setQuoteAsset: (value: string) => void;
  exchangeId?: string;
  setExchangeId?: (value: string) => void;
  defaultType?: string;
  setDefaultType?: (value: string) => void;
  sandbox?: boolean;
  setSandbox?: (value: boolean) => void;
  magic: string;
  setMagic: (value: string) => void;
  maxMargin: string;
  setMaxMargin: (value: string) => void;
  busy: boolean;
  onSubmit: () => void;
  submitLabel: string;
  compact?: boolean;
}) {
  const isBridge = isBridgeKind(kind);
  const isMt5 = kind === "mt5";
  const isPaper = isPaperKind(kind);
  const isMoomoo = kind === "moomoo_live";
  const isRest = !isBridge && !isMt5 && !isPaper;
  const isAlpaca = kind === "alpaca";
  const isIbkr = kind === "ibkr";
  const directSpec = credentialSpec(kind);
  const selected = kinds.find((entry) => entry.id === kind);
  const endpointPlaceholder = isAlpaca
    ? "https://paper-api.alpaca.markets"
    : isIbkr
      ? "https://localhost:5000/v1/api"
      : "blank = the broker's default endpoint";
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        <label className="col-span-2 space-y-1">
          <span className="text-[10px] tracking-normal text-muted-foreground">Broker type</span>
          {allowKindChange ? (
            <Select
              value={kind}
              onValueChange={(value) => {
                if (!value) return;
                setKind(value);
                const next = kinds.find((entry) => entry.id === value);
                if (next && !next.modes.includes("demo") && mode === "demo") {
                  setMode("live");
                }
                // A blank label follows the selected kind instead of silently
                // saving the previous broker's name.
                if (next && !label.trim()) setLabel(next.label);
              }}
            >
              <SelectTrigger className={cn(inputClass, "h-auto w-full justify-between py-1.5")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="min-w-[var(--anchor-width)] max-h-72">
                {kinds.length === 0 && (
                  <SelectItem value="__unavailable" disabled>
                    No broker registry (runtime offline)
                  </SelectItem>
                )}
                {kinds.map((entry) => (
                  <SelectItem key={entry.id} value={entry.id} disabled={!entry.available}>
                    {entry.label}
                    {entry.available ? "" : " (unavailable)"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <p className="rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
              {selected?.label ?? kind}
            </p>
          )}
          {allowKindChange && selected && !selected.available && (
            <span className="block text-[10px] text-amber-200/80">
              {selected.unavailableReason ?? "This broker is unavailable on this host."}
            </span>
          )}
        </label>
        <label className="col-span-2 space-y-1">
          <span className="text-[10px] tracking-normal text-muted-foreground">Label</span>
          <input
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder={selected?.label ?? "Connection label"}
            className={inputClass}
          />
        </label>
        <label className="space-y-1">
          <span className="text-[10px] tracking-normal text-muted-foreground">Mode</span>
          <Select
            value={mode}
            onValueChange={(value) => setMode(value === "live" ? "live" : "demo")}
          >
            <SelectTrigger className={cn(inputClass, "h-auto w-full justify-between py-1.5")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="min-w-[var(--anchor-width)]">
              <SelectItem value="demo" disabled={Boolean(selected && !selected.modes.includes("demo"))}>
                Demo
              </SelectItem>
              <SelectItem value="live">Live (arm in Settings)</SelectItem>
            </SelectContent>
          </Select>
        </label>
        <label className="space-y-1">
          <span className="text-[10px] tracking-normal text-muted-foreground">
            Max margin / order (live)
          </span>
          <input
            value={maxMargin}
            onChange={(event) => setMaxMargin(event.target.value)}
            placeholder="required to arm live"
            className={inputClass}
          />
        </label>
        {(isMt5 || isBridge || isMoomoo) && (
          <label className="space-y-1">
            <span className="text-[10px] tracking-normal text-muted-foreground">Magic</span>
            <input value={magic} onChange={(event) => setMagic(event.target.value)} className={inputClass} />
          </label>
        )}
        {isBridge && (
          <>
            <label className="col-span-2 space-y-1">
              <span className="text-[10px] tracking-normal text-muted-foreground">
                Bridge URL
              </span>
              <input
                value={bridgeUrl}
                onChange={(event) => setBridgeUrl(event.target.value)}
                placeholder="http://127.0.0.1:8090"
                className={inputClass}
              />
            </label>
            <label className="col-span-2 space-y-1">
              <span className="text-[10px] tracking-normal text-muted-foreground">
                Secret name (env var or secret:// ref, optional)
              </span>
              <input
                value={bridgeSecretRef}
                onChange={(event) => setBridgeSecretRef(event.target.value)}
                placeholder="MT4_BRIDGE_TOKEN"
                className={inputClass}
              />
            </label>
          </>
        )}
        {isMt5 && (
          <>
            <label className="col-span-2 space-y-1">
              <span className="text-[10px] tracking-normal text-muted-foreground">
                Terminal path (optional — auto-detected)
              </span>
              <input
                value={terminalPath}
                onChange={(event) => setTerminalPath(event.target.value)}
                placeholder="Leave blank: Eclipse finds the installed MetaTrader 5"
                className={inputClass}
              />
            </label>
            <label className="space-y-1">
              <span className="text-[10px] tracking-normal text-muted-foreground">
                MT5 login (account number)
              </span>
              <input
                value={login}
                onChange={(event) => setLogin(event.target.value)}
                placeholder="e.g. 114826727"
                autoComplete="off"
                className={inputClass}
              />
            </label>
            <label className="space-y-1">
              <span className="text-[10px] tracking-normal text-muted-foreground">MT5 password</span>
              <input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder={passwordSaved ? "Saved encrypted — leave blank to keep" : "Stored encrypted in vault"}
                autoComplete="new-password"
                className={inputClass}
              />
            </label>
            <label className="col-span-2 space-y-1">
              <span className="text-[10px] tracking-normal text-muted-foreground">
                MT5 server (needed for auto-login)
              </span>
              <input
                value={server}
                onChange={(event) => setServer(event.target.value)}
                placeholder="e.g. ICMarkets-Demo — shown in MT5's Login dialog or broker email"
                autoComplete="off"
                className={inputClass}
              />
            </label>
            <p className="col-span-2 text-[10px] leading-relaxed text-muted-foreground/80">
              Only the login, password and server are needed to let Eclipse log in — leave the
              terminal path blank and Eclipse finds the installed MT5 automatically. Don&apos;t know
              the server name? Log in once inside MT5 and leave the credential fields blank;
              Eclipse attaches to that saved account.
            </p>
          </>
        )}
        {isRest && (
          <>
            {kind === "ccxt" && setExchangeId && setDefaultType && setSandbox && (
              <CcxtExchangePicker
                exchangeId={exchangeId}
                setExchangeId={setExchangeId}
                defaultType={defaultType}
                setDefaultType={setDefaultType}
                sandbox={sandbox}
                setSandbox={setSandbox}
                inputClass={inputClass}
              />
            )}
            <label className="col-span-2 space-y-1">
              <span className="text-[10px] tracking-normal text-muted-foreground">
                {isMoomoo
                  ? "OpenD host:port (optional, default 127.0.0.1:11111)"
                  : isIbkr
                    ? "Client Portal gateway URL"
                    : "API base URL (optional)"}
              </span>
              <input
                value={baseUrl}
                onChange={(event) => setBaseUrl(event.target.value)}
                placeholder={isMoomoo ? "http://127.0.0.1:11111" : endpointPlaceholder}
                className={inputClass}
              />
            </label>
            {kind === "dhan" && (
              <label className="col-span-2 space-y-1">
                <span className="text-[10px] tracking-normal text-muted-foreground">
                  Dhan client ID (required)
                </span>
                <input
                  value={clientId}
                  onChange={(event) => setClientId(event.target.value)}
                  placeholder="1000000001"
                  autoComplete="off"
                  className={inputClass}
                />
              </label>
            )}
            {isAlpaca && (
              <label className="col-span-2 space-y-1">
                <span className="text-[10px] tracking-normal text-muted-foreground">
                  Market-data base URL
                </span>
                <input
                  value={dataUrl}
                  onChange={(event) => setDataUrl(event.target.value)}
                  placeholder="https://data.alpaca.markets"
                  className={inputClass}
                />
              </label>
            )}
            <label className="col-span-2 space-y-1">
              <span className="text-[10px] tracking-normal text-muted-foreground">
                Credential name (advanced — env var or secret:// ref)
              </span>
              <input
                value={credentialRef}
                onChange={(event) => setCredentialRef(event.target.value)}
                placeholder={
                  isMoomoo
                    ? "MOOMOO_UNLOCK_SECRET (optional)"
                    : isAlpaca
                      ? "ALPACA_KEYS"
                      : isIbkr
                        ? "IBKR_GATEWAY_COOKIE"
                        : "BROKER_KEYS"
                }
                className={inputClass}
              />
            </label>
            <label className="col-span-2 space-y-1">
              <span className="text-[10px] tracking-normal text-muted-foreground">
                Broker account id (optional)
              </span>
              <input
                value={brokerAccountId}
                onChange={(event) => setBrokerAccountId(event.target.value)}
                placeholder={isIbkr ? "DU1234567" : "discovered when blank"}
                className={inputClass}
              />
            </label>
            {!isMoomoo && (
              <label className="col-span-2 space-y-1">
                <span className="text-[10px] tracking-normal text-muted-foreground">
                  Quote asset for spot closes (optional)
                </span>
                <input
                  value={quoteAsset}
                  onChange={(event) => setQuoteAsset(event.target.value)}
                  placeholder="USDT / USD — blank uses the venue's listed pairs"
                  className={inputClass}
                />
              </label>
            )}
          </>
        )}
        {directSpec && (
          <>
            {directSpec.fields.map((field) => (
              <label key={field.key} className="space-y-1">
                <span className="text-[10px] tracking-normal text-muted-foreground">
                  {field.label}
                </span>
                <input
                  type="password"
                  value={credentialParts[field.key] ?? ""}
                  onChange={(event) => setCredentialPart(field.key, event.target.value)}
                  placeholder={
                    credentialSaved
                      ? "Saved encrypted — leave blank to keep"
                      : (field.placeholder ?? "Stored encrypted in vault")
                  }
                  autoComplete="new-password"
                  className={inputClass}
                />
              </label>
            ))}
            {directSpec.hint && (
              <p className="col-span-2 text-[10px] text-muted-foreground/80">
                {directSpec.hint}
              </p>
            )}
          </>
        )}
      </div>
      {!compact && (
        <p className="text-[10px] text-muted-foreground">
          {isBridge ? (
            <>
              The bridge runs next to the terminal/gateway and owns the broker login. Eclipse reads
              the documented JSON contract and, when the bridge implements the write endpoints, can
              place, cancel, close and modify. Point it at loopback; an optional bearer token is
              stored encrypted in the local vault.
            </>
          ) : isMt5 ? (
            <>
              Enter your MT5 login, password and server (or saved account) and Eclipse connects the
              terminal itself — the password is encrypted in the local vault and never sent to the
              model. Leave login/password blank to attach to the account already logged into the
              terminal. Enable <span className="font-medium text-foreground">Algo Trading</span> in
              MT5 before placing any order.
            </>
          ) : isMoomoo ? (
            <>
              Runs against a local <span className="font-medium text-foreground">moomoo OpenD</span> gateway
              (<span className="font-mono">pip install futu-api</span>). The demo mode uses the OpenD
              simulate account; live uses the real account and must be unlocked in OpenD (or by pointing
              the credential at the trade-password secret). Market defaults to US, security firm to FUTUINC.
            </>
          ) : isPaper ? (
            <>
              Offline paper book with the same preview/submit/cancel surface. Live connectivity for
              this venue needs partner credentials and is refused here.
            </>
          ) : kind === "ccxt" ? (
            <>
              Connect any exchange supported by <span className="font-medium text-foreground">CCXT</span>{" "}
              (100+ venues including Hyperliquid, Phemex, HTX &amp; Poloniex). Leave API keys blank for
              public quotes/symbol info, or use a <span className="font-medium text-foreground">read-only</span>{" "}
              key for balances, positions and order history. Keys are encrypted in your local vault and
              never sent to the model. Order execution stays off by default for safety.
            </>
          ) : (
            <>
              Enter the broker&apos;s credential fields — values are encrypted in the local vault and
              never put in the connection row or sent to the model. The advanced field accepts an
              env-var or secret:// name instead. Every REST kind places orders through the same
              preview → approval → single-send path; a paper/sandbox host is the demo account.
            </>
          )}
        </p>
      )}
      {!compact && (
        <p className="text-[10px] leading-relaxed text-muted-foreground/70">
          {BROKER_RESPONSIBILITY_NOTICE}
        </p>
      )}
      <Button type="button" size="sm" className="w-full" onClick={onSubmit} disabled={busy}>
        {busy ? <Loader2 size={12} className="animate-spin" /> : <Handshake size={12} />}
        {submitLabel}
      </Button>
    </div>
  );
}
