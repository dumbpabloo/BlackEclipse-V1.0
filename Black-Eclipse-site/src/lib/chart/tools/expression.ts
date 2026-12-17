// Closed expression evaluator for declarative Chart Tools.
// Values are numbers, booleans, or series (arrays with nulls). No eval/new
// Function; a tiny tokenizer/recursive-descent parser over an allow-listed
// grammar: numbers, identifiers, + - * /, comparisons, ternary, and calls to a
// closed function set.

export type Scalar = number | boolean;
export type Series = Array<number | null>;
export type Value = Scalar | Series | Array<boolean | null>;

const FUNCTIONS = new Set([
  'abs', 'add', 'clip', 'cumsum', 'diff', 'div', 'ema', 'log', 'max', 'min',
  'mul', 'ratio', 'rolling_max', 'rolling_mean', 'rolling_min', 'rolling_std',
  'rolling_sum', 'shift', 'sqrt', 'sub', 'sum',
]);

type Token = { type: 'num' | 'id' | 'op' | 'eof'; value: string };

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) { i += 1; continue; }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(source[i + 1] ?? ''))) {
      let j = i + 1;
      while (j < source.length && /[0-9.]/.test(source[j])) j += 1;
      tokens.push({ type: 'num', value: source.slice(i, j) });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < source.length && /[A-Za-z0-9_]/.test(source[j])) j += 1;
      tokens.push({ type: 'id', value: source.slice(i, j) });
      i = j;
      continue;
    }
    const two = source.slice(i, i + 2);
    if (['<=', '>=', '==', '!='].includes(two)) {
      tokens.push({ type: 'op', value: two });
      i += 2;
      continue;
    }
    if ('+-*/(),<>?:'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }
    throw new Error(`unsupported character '${ch}'`);
  }
  tokens.push({ type: 'eof', value: '' });
  return tokens;
}

function isSeries(value: Value): value is Series | Array<boolean | null> {
  return Array.isArray(value);
}

function toSeries(value: Value, length: number): Series {
  if (Array.isArray(value)) return value.map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : null));
  return new Array(length).fill(typeof value === 'number' ? value : NaN);
}

function mapBinary(a: Value, b: Value, length: number, fn: (x: number, y: number) => number): Value {
  if (!isSeries(a) && !isSeries(b)) return fn(Number(a), Number(b));
  const sa = toSeries(a, length);
  const sb = toSeries(b, length);
  const out: Series = new Array(length);
  for (let i = 0; i < length; i += 1) {
    const x = sa[i] as number | null;
    const y = sb[i] as number | null;
    out[i] = x == null || y == null ? null : fn(x, y);
  }
  return out;
}

function mapUnary(a: Value, length: number, fn: (x: number) => number): Value {
  if (!isSeries(a)) return fn(Number(a));
  return toSeries(a, length).map((x) => (x == null ? null : fn(x)));
}

function compare(a: Value, b: Value, length: number, fn: (x: number, y: number) => boolean): Value {
  if (!isSeries(a) && !isSeries(b)) return fn(Number(a), Number(b));
  const sa = toSeries(a, length);
  const sb = toSeries(b, length);
  const out: Array<boolean | null> = new Array(length);
  for (let i = 0; i < length; i += 1) {
    const x = sa[i] as number | null;
    const y = sb[i] as number | null;
    out[i] = x == null || y == null ? null : fn(x, y);
  }
  return out;
}

function rolling(values: Series, period: number, mode: 'sum' | 'mean' | 'min' | 'max' | 'std'): Series {
  const n = Math.max(1, Math.round(period));
  const out: Series = new Array(values.length).fill(null);
  let sum = 0;
  let sumSq = 0;
  let count = 0;
  const window: Array<number | null> = [];
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    window.push(v);
    if (v != null) { sum += v; sumSq += v * v; count += 1; }
    if (window.length > n) {
      const old = window.shift();
      if (old != null) { sum -= old; sumSq -= old * old; count -= 1; }
    }
    if (window.length < n || count === 0) continue;
    if (mode === 'sum') out[i] = sum;
    else if (mode === 'mean') out[i] = sum / count;
    else if (mode === 'min') out[i] = Math.min(...window.filter((x): x is number => x != null));
    else if (mode === 'max') out[i] = Math.max(...window.filter((x): x is number => x != null));
    else {
      const mean = sum / count;
      out[i] = Math.sqrt(Math.max(0, sumSq / count - mean * mean));
    }
  }
  return out;
}

function ema(values: Series, span: number): Series {
  const n = Math.max(1, span);
  const alpha = 2 / (n + 1);
  const out: Series = new Array(values.length).fill(null);
  let prev: number | null = null;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (v != null) prev = prev == null ? v : prev + alpha * (v - prev);
    out[i] = prev;
  }
  return out;
}

function callFunction(name: string, args: Value[], length: number): Value {
  if (!FUNCTIONS.has(name)) throw new Error(`function '${name}' is not allowed`);
  const seriesArg = (index = 0): Series => toSeries(args[index], length);
  const scalarArg = (index: number, fallback: number): number => {
    const v = args[index];
    if (Array.isArray(v)) throw new Error(`${name} expects a number`);
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  };
  switch (name) {
    case 'abs': return mapUnary(args[0], length, Math.abs);
    case 'log': return mapUnary(args[0], length, (x) => (x > 0 ? Math.log(x) : NaN));
    case 'sqrt': return mapUnary(args[0], length, (x) => (x >= 0 ? Math.sqrt(x) : NaN));
    case 'clip': return mapUnary(args[0], length, (x) => Math.min(scalarArg(2, Infinity), Math.max(scalarArg(1, -Infinity), x)));
    case 'add': return mapBinary(args[0], args[1], length, (a, b) => a + b);
    case 'sub': return mapBinary(args[0], args[1], length, (a, b) => a - b);
    case 'mul': return mapBinary(args[0], args[1], length, (a, b) => a * b);
    case 'div': return mapBinary(args[0], args[1], length, (a, b) => (b === 0 ? NaN : a / b));
    case 'ratio': return mapBinary(args[0], args[1], length, (a, b) => (b === 0 ? NaN : a / b));
    case 'min': return mapBinary(args[0], args[1], length, Math.min);
    case 'max': return mapBinary(args[0], args[1], length, Math.max);
    case 'sum': return seriesArg().reduce<number>((acc, v) => acc + (v ?? 0), 0);
    case 'cumsum': {
      const src = seriesArg();
      let acc = 0;
      return src.map((v) => { if (v != null) acc += v; return v == null ? null : acc; });
    }
    case 'diff': {
      const src = seriesArg();
      const period = scalarArg(1, 1);
      return src.map((v, i) => (v == null || i < period || src[i - period] == null ? null : v - (src[i - period] as number)));
    }
    case 'shift': {
      const src = seriesArg();
      const period = scalarArg(1, 1);
      return src.map((_, i) => (i < period ? null : src[i - period] ?? null));
    }
    case 'rolling_sum': return rolling(seriesArg(), scalarArg(1, 14), 'sum');
    case 'rolling_mean': return rolling(seriesArg(), scalarArg(1, 14), 'mean');
    case 'rolling_min': return rolling(seriesArg(), scalarArg(1, 14), 'min');
    case 'rolling_max': return rolling(seriesArg(), scalarArg(1, 14), 'max');
    case 'rolling_std': return rolling(seriesArg(), scalarArg(1, 14), 'std');
    case 'ema': return ema(seriesArg(), scalarArg(1, 14));
    default: throw new Error(`function '${name}' is not implemented`);
  }
}

class Parser {
  private pos = 0;
  constructor(private tokens: Token[], private context: Record<string, Value>, private length: number) {}

  private peek(): Token { return this.tokens[this.pos]; }
  private consume(): Token { return this.tokens[this.pos++]; }
  private expectOp(op: string): void {
    const tok = this.consume();
    if (tok.type !== 'op' || tok.value !== op) throw new Error(`expected '${op}'`);
  }

  parse(): Value {
    const value = this.ternary();
    if (this.peek().type !== 'eof') throw new Error(`unexpected token '${this.peek().value}'`);
    return value;
  }

  private ternary(): Value {
    const cond = this.comparison();
    if (this.peek().type === 'op' && this.peek().value === '?') {
      this.consume();
      const yes = this.ternary();
      this.expectOp(':');
      const no = this.ternary();
      if (!Array.isArray(cond)) return cond ? yes : no;
      const cy = toSeries(yes, this.length);
      const cn = toSeries(no, this.length);
      return cond.map((c, i) => (c ? cy[i] : cn[i]));
    }
    return cond;
  }

  private comparison(): Value {
    let left = this.additive();
    while (this.peek().type === 'op' && ['<', '>', '<=', '>=', '==', '!='].includes(this.peek().value)) {
      const op = this.consume().value;
      const right = this.additive();
      left = compare(left, right, this.length, (a, b) => {
        if (op === '<') return a < b;
        if (op === '>') return a > b;
        if (op === '<=') return a <= b;
        if (op === '>=') return a >= b;
        if (op === '==') return a === b;
        return a !== b;
      });
    }
    return left;
  }

  private additive(): Value {
    let left = this.multiplicative();
    while (this.peek().type === 'op' && (this.peek().value === '+' || this.peek().value === '-')) {
      const op = this.consume().value;
      const right = this.multiplicative();
      left = mapBinary(left, right, this.length, op === '+' ? (a, b) => a + b : (a, b) => a - b);
    }
    return left;
  }

  private multiplicative(): Value {
    let left = this.unary();
    while (this.peek().type === 'op' && (this.peek().value === '*' || this.peek().value === '/')) {
      const op = this.consume().value;
      const right = this.unary();
      left = mapBinary(left, right, this.length, op === '*' ? (a, b) => a * b : (a, b) => (b === 0 ? NaN : a / b));
    }
    return left;
  }

  private unary(): Value {
    if (this.peek().type === 'op' && (this.peek().value === '-' || this.peek().value === '+')) {
      const op = this.consume().value;
      const value = this.unary();
      if (op === '+') return value;
      return mapUnary(value, this.length, (x) => -x);
    }
    return this.primary();
  }

  private primary(): Value {
    const tok = this.consume();
    if (tok.type === 'num') {
      const value = Number(tok.value);
      if (!Number.isFinite(value)) throw new Error(`bad number '${tok.value}'`);
      return value;
    }
    if (tok.type === 'id') {
      if (tok.value === 'true') return true;
      if (tok.value === 'false') return false;
      if (this.peek().type === 'op' && this.peek().value === '(') {
        this.consume();
        const args: Value[] = [];
        if (!(this.peek().type === 'op' && this.peek().value === ')')) {
          args.push(this.ternary());
          while (this.peek().type === 'op' && this.peek().value === ',') {
            this.consume();
            args.push(this.ternary());
          }
        }
        this.expectOp(')');
        return callFunction(tok.value, args, this.length);
      }
      if (!(tok.value in this.context)) throw new Error(`unknown identifier '${tok.value}'`);
      return this.context[tok.value];
    }
    if (tok.type === 'op' && tok.value === '(') {
      const value = this.ternary();
      this.expectOp(')');
      return value;
    }
    throw new Error(`unexpected token '${tok.value || 'end'}'`);
  }
}

export function evaluateExpression(expression: string, context: Record<string, Value>, length: number): Value {
  if (typeof expression !== 'string' || !expression.trim()) throw new Error('empty expression');
  if (expression.length > 600) throw new Error('expression is too long');
  const tokens = tokenize(expression);
  return new Parser(tokens, context, length).parse();
}

export const EXPRESSION_FUNCTIONS = [...FUNCTIONS];
