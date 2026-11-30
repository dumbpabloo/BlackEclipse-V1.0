"use strict";

// `black run` — one agent turn from a script, without the desktop window.
//
// The CLI is deliberately a THIN client over the same front door the app uses:
// POST /api/harness/chat/stream, then consume the SSE frames the runtime
// already emits. It does not resolve models, tools, permissions or memory; the
// front door does that, so a CLI run and a UI run cannot drift.
//
// This module is CommonJS because `bin/black.js` is CommonJS and must run
// without a build step. The pure helpers are exported for the vitest suite.

const fs = require("fs");
const path = require("path");

const DEFAULT_SERVER = process.env.BE_CLI_SERVER || "http://127.0.0.1:3100";
const DEFAULT_TIMEOUT_S = 600;

const EXIT = Object.freeze({
  OK: 0,
  RUN_FAILED: 1,
  REFUSED: 2,
  UNAVAILABLE: 3,
  PROVIDER: 4,
  TIMEOUT: 124,
  CANCELLED: 130,
});

const VALUE_FLAGS = new Set([
  "--input",
  "--server",
  "--timeout",
  "--chat-id",
  "--agent",
  "--model",
  "--provider",
  "--history",
  "--out",
]);

const BOOLEAN_FLAGS = new Set([
  "--json",
  "--stream",
  "--quiet",
  "--help",
  "-h",
]);

class CliError extends Error {
  constructor(message, code = "CLI_INVALID") {
    super(message);
    this.code = code;
  }
}

/** Parse `black run` arguments. Pure; throws CliError on an unknown flag. */
function parseArgs(argv) {
  const options = {
    prompt: "",
    input: null,
    server: DEFAULT_SERVER,
    timeoutMs: DEFAULT_TIMEOUT_S * 1000,
    chatId: "",
    agentId: "",
    model: "",
    modelProvider: "",
    historyPath: "",
    outDir: "",
    json: false,
    stream: false,
    quiet: false,
    help: false,
  };
  const positional = [];
  let rest = false;

  for (let index = 0; index < argv.length; index += 1) {
    let arg = argv[index];
    if (rest) {
      positional.push(arg);
      continue;
    }
    if (arg === "--") {
      rest = true;
      continue;
    }
    let value = null;
    const eq = arg.indexOf("=");
    if (arg.startsWith("--") && eq !== -1) {
      value = arg.slice(eq + 1);
      arg = arg.slice(0, eq);
    }
    if (BOOLEAN_FLAGS.has(arg)) {
      if (value !== null) throw new CliError(`${arg} does not take a value`);
      if (arg === "--json") options.json = true;
      else if (arg === "--stream") options.stream = true;
      else if (arg === "--quiet") options.quiet = true;
      else options.help = true;
      continue;
    }
    if (!VALUE_FLAGS.has(arg)) {
      if (arg.startsWith("-")) throw new CliError(`unknown option ${arg}`);
      positional.push(value === null ? arg : `${arg}=${value}`);
      continue;
    }
    if (value === null) {
      index += 1;
      value = argv[index];
    }
    if (value === undefined || value === null || value === "") {
      throw new CliError(`${arg} needs a value`);
    }
    switch (arg) {
      case "--input":
        options.input = value;
        break;
      case "--server":
        options.server = value.replace(/\/+$/, "");
        break;
      case "--timeout": {
        const seconds = Number(value);
        if (!Number.isFinite(seconds) || seconds <= 0) {
          throw new CliError("--timeout must be a positive number of seconds");
        }
        options.timeoutMs = Math.round(seconds * 1000);
        break;
      }
      case "--chat-id":
        options.chatId = value;
        break;
      case "--agent":
        options.agentId = value;
        break;
      case "--model":
        options.model = value;
        break;
      case "--provider":
        options.modelProvider = value;
        break;
      case "--history":
        options.historyPath = value;
        break;
      case "--out":
        options.outDir = path.resolve(value);
        break;
      default:
        throw new CliError(`unknown option ${arg}`);
    }
  }

  options.prompt = positional.join(" ").trim();
  if (options.input !== null && options.input !== "-") {
    const fromInput = options.input.trim();
    options.prompt = options.prompt ? `${options.prompt}\n\n${fromInput}` : fromInput;
  }
  return options;
}

/** A dependency-free SSE frame parser. Returns a feed + flush pair. */
function createSseParser(onEvent) {
  let buffer = "";
  const emit = (frame) => {
    const lines = frame.split("\n");
    let event = "message";
    const dataLines = [];
    for (const line of lines) {
      if (!line || line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") event = value || "message";
      else if (field === "data") dataLines.push(value);
    }
    if (!dataLines.length) return;
    const raw = dataLines.join("\n");
    let data = raw;
    try {
      data = JSON.parse(raw);
    } catch {
      /* keep the raw text; an upstream diagnostic is still useful */
    }
    onEvent(event, data);
  };

  return {
    push(text) {
      buffer += String(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      let index = buffer.indexOf("\n\n");
      while (index !== -1) {
        const frame = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (frame.trim()) emit(frame);
        index = buffer.indexOf("\n\n");
      }
    },
    flush() {
      if (buffer.trim()) emit(buffer);
      buffer = "";
    },
  };
}

function terminalStatus(final) {
  const status = String((final && final.status) || "").toLowerCase();
  if (status === "completed" || status === "succeeded" || status === "success") return "completed";
  if (status === "cancelled" || status === "canceled") return "cancelled";
  if (status === "interrupted") return "interrupted";
  return "failed";
}

function exitForFinal(final) {
  const status = terminalStatus(final);
  if (status === "completed") return EXIT.OK;
  if (status === "cancelled") return EXIT.CANCELLED;
  const code = String((final && (final.errorCode || final.code)) || "").toUpperCase();
  if (/PROVIDER|MODEL_AUTH|API_KEY|RATE_LIMIT/.test(code)) return EXIT.PROVIDER;
  if (/INVALID_INPUT|POLICY|APPROVAL|REFUS|DENIED|FORBIDDEN/.test(code)) return EXIT.REFUSED;
  if (/UNAVAILABLE|RUNTIME|ORPHAN|NOT_CONFIGURED/.test(code)) return EXIT.UNAVAILABLE;
  return EXIT.RUN_FAILED;
}

function exitForHttp(status, code) {
  const normalized = String(code || "").toUpperCase();
  if (/PROVIDER_NOT_CONFIGURED|PROVIDER_AUTH|API_KEY/.test(normalized)) return EXIT.PROVIDER;
  if (status === 401 || status === 403 || status === 400 || status === 422) return EXIT.REFUSED;
  if (status === 503 || status === 502 || status === 504 || status === 429) return EXIT.UNAVAILABLE;
  return EXIT.RUN_FAILED;
}

async function readStdin(stream = process.stdin) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Run one turn and consume the stream.
 *
 * Returns { exitCode, final, httpStatus, response } — never calls process.exit,
 * so tests and callers can decide what to do.
 */
async function streamRun(options, deps = {}) {
  const fetchImpl = deps.fetchImpl || fetch;
  const onEvent = deps.onEvent || (() => {});
  const onDelta = deps.onDelta || (() => {});
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs || DEFAULT_TIMEOUT_S * 1000);

  const body = {
    query: options.prompt,
    history: Array.isArray(options.history) ? options.history : [],
  };
  if (options.chatId) body.chatId = options.chatId;
  if (options.agentId) body.agentId = options.agentId;
  if (options.model) body.model = options.model;
  if (options.modelProvider) body.modelProvider = options.modelProvider;

  let response;
  try {
    response = await fetchImpl(`${options.server}/api/harness/chat/stream`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
        "x-be-client-id": "black-cli",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    if (timedOut) {
      return { exitCode: EXIT.TIMEOUT, final: null, httpStatus: 0, response: null, error: "timed out" };
    }
    const detail =
      (err && err.cause && (err.cause.code || err.cause.message)) ||
      (err && err.message) ||
      String(err);
    return {
      exitCode: EXIT.UNAVAILABLE,
      final: null,
      httpStatus: 0,
      response: null,
      error: `could not reach ${options.server} (${detail}) - start the app or check "black status"`,
    };
  }

  if (!response.ok) {
    clearTimeout(timer);
    let payload = {};
    try {
      payload = await response.json();
    } catch {
      /* a non-JSON error body is still an error */
    }
    return {
      exitCode: exitForHttp(response.status, payload.code),
      final: null,
      httpStatus: response.status,
      response: null,
      error: payload.error || `HTTP ${response.status}`,
      code: payload.code,
    };
  }

  if (!response.body) {
    clearTimeout(timer);
    return { exitCode: EXIT.UNAVAILABLE, final: null, httpStatus: response.status, response: null, error: "no response body" };
  }

  let final = null;
  let streamError = null;
  const parser = createSseParser((event, data) => {
    onEvent(event, data);
    if (event === "model.delta") {
      const text =
        (data && typeof data === "object" && typeof data.text === "string" && data.text) ||
        (data && data.data && typeof data.data.text === "string" && data.data.text) ||
        "";
      if (text) onDelta(text);
    }
    if (event === "client.final" && data && typeof data === "object") final = data;
    if (event === "client.error") {
      streamError = (data && (data.message || data.error)) || "stream error";
    }
  });

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      parser.push(decoder.decode(value, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.flush();
  } catch (err) {
    if (!timedOut) streamError = err && err.message ? err.message : String(err);
  } finally {
    clearTimeout(timer);
    try {
      reader.releaseLock();
    } catch {
      /* already released */
    }
  }

  if (timedOut) {
    return { exitCode: EXIT.TIMEOUT, final, httpStatus: response.status, response, error: "timed out" };
  }
  if (!final) {
    return {
      exitCode: EXIT.RUN_FAILED,
      final: null,
      httpStatus: response.status,
      response,
      error: streamError || "the stream ended without a final result",
    };
  }
  return {
    exitCode: exitForFinal(final),
    final,
    httpStatus: response.status,
    response,
    error: terminalStatus(final) === "completed" ? null : final.error || streamError || "run failed",
  };
}

function writeRunOutput(outDir, final, result) {
  fs.mkdirSync(outDir, { recursive: true });
  const written = [];
  if (final && typeof final.output === "string" && final.output.length) {
    const answer = path.join(outDir, "answer.md");
    fs.writeFileSync(answer, final.output, "utf8");
    written.push(answer);
  }
  const record = path.join(outDir, "run.json");
  fs.writeFileSync(record, `${JSON.stringify({ ...final, exitCode: result.exitCode }, null, 2)}\n`, "utf8");
  written.push(record);
  return written;
}

function helpText() {
  return `Usage: black run [prompt] [options]

Run one agent turn through the app's own front door and print the result.
Start the app (or its server) first; the CLI attaches to it.

Options:
  --input <text|->     Prompt text, or - to read stdin (stdin is used when no
                       prompt is given and stdin is piped)
  --server <url>       Front door base URL (default ${DEFAULT_SERVER})
  --timeout <seconds>  Hard timeout (default ${DEFAULT_TIMEOUT_S})
  --agent <id>         Agent id (default: the runtime's eclipse-agent)
  --model <id>         Model id override
  --provider <id>      Provider id override
  --chat-id <id>       Continue an existing chat's context
  --history <file>     JSON array of {role, content} turns to send as history
  --out <dir>          Write answer.md and run.json to a directory
  --stream             Print model deltas as they arrive
  --json               Emit every SSE frame as one JSON object per line
  --quiet              Print only the final answer
  -h, --help           This help

Exit codes:
  0 completed   1 run failed   2 refused   3 runtime unavailable
  4 provider/config   124 timeout   130 cancelled
`;
}

/**
 * CLI entry. Returns an exit code; `bin/black.js` sets process.exitCode.
 * `deps` exists for the test harness (fetch/stdout/stderr/stdin).
 */
async function main(argv, deps = {}) {
  const stdout = deps.stdout || process.stdout;
  const stderr = deps.stderr || process.stderr;
  let options;
  try {
    options = parseArgs(argv);
  } catch (err) {
    stderr.write(`[black] ${err.message}\n`);
    stderr.write("Try: black run --help\n");
    return EXIT.REFUSED;
  }
  if (options.help) {
    stdout.write(helpText());
    return EXIT.OK;
  }

  if (options.input === "-" || !options.prompt) {
    const stdin = deps.stdin || process.stdin;
    if (options.input === "-" || !stdin.isTTY) {
      const text = (await readStdin(stdin)).trim();
      options.prompt = options.prompt ? `${options.prompt}\n\n${text}` : text;
    }
  }
  if (!options.prompt) {
    stderr.write("[black] a prompt is required (pass it as an argument, --input, or piped stdin)\n");
    stderr.write("Try: black run --help\n");
    return EXIT.REFUSED;
  }

  if (options.historyPath) {
    try {
      const parsed = JSON.parse(fs.readFileSync(options.historyPath, "utf8"));
      if (!Array.isArray(parsed)) throw new Error("history must be a JSON array");
      options.history = parsed;
    } catch (err) {
      stderr.write(`[black] could not read --history: ${err.message}\n`);
      return EXIT.REFUSED;
    }
  }

  let sawDelta = false;
  const result = await streamRun(options, {
    fetchImpl: deps.fetchImpl,
    onEvent: (event, data) => {
      if (options.json) stdout.write(`${JSON.stringify({ event, data })}\n`);
    },
    onDelta: (text) => {
      sawDelta = true;
      if (options.stream && !options.json) stdout.write(text);
    },
  });

  if (options.outDir) {
    try {
      const written = writeRunOutput(options.outDir, result.final, result);
      stderr.write(`[black] wrote ${written.join(", ")}\n`);
    } catch (err) {
      stderr.write(`[black] could not write --out: ${err.message}\n`);
    }
  }

  if (options.json) {
    // The stream already carried client.final; add a compact terminal record
    // with the CLI's own exit classification so scripts do not re-derive it.
    stdout.write(`${JSON.stringify({
      event: "cli.result",
      data: {
        runId: result.final ? result.final.runId : null,
        status: result.final ? result.final.status : null,
        exitCode: result.exitCode,
        error: result.error || null,
      },
    })}\n`);
  } else if (result.final && terminalStatus(result.final) === "completed") {
    if (options.stream && sawDelta) {
      stdout.write("\n");
    } else {
      const output = typeof result.final.output === "string" ? result.final.output : "";
      if (output) stdout.write(output.endsWith("\n") ? output : `${output}\n`);
    }
  } else {
    stderr.write(`[black] ${result.error || "run failed"}\n`);
  }

  return result.exitCode;
}

module.exports = {
  EXIT,
  DEFAULT_SERVER,
  CliError,
  parseArgs,
  createSseParser,
  exitForFinal,
  exitForHttp,
  terminalStatus,
  streamRun,
  writeRunOutput,
  readStdin,
  helpText,
  main,
};
