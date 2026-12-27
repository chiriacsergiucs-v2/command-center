// Pure, browser-safe prompt assembly: no eval, no I/O.
import type { Component, Variable } from './prompts.js';

export interface ComposeLibrary {
  snippet(id: string): { body: string; parameters: Variable[] } | undefined;
  group(id: string): Component[] | undefined;
  /** A nested prompt: its composition when it has one, otherwise its body. */
  template(id: string): { body: string; components?: Component[]; variables?: Variable[] } | undefined;
}

export interface ComposeIssue {
  componentId: string | null;
  message: string;
}
export interface MissingParameter {
  componentId: string | null;
  snippetId: string;
  parameter: string;
}

export interface ComposeResult {
  text: string;
  /** Problems that block assembly. */
  errors: ComposeIssue[];
  warnings: ComposeIssue[];
  missing: MissingParameter[];
  included: string[];
}

export const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TOKEN = /\{\{\s*(?:snippet:([A-Za-z0-9_-]{1,64})|([A-Za-z_][A-Za-z0-9_]{0,63}))\s*\}\}/g;
export const OPTIONAL_BLOCK = /\[\[optional:([A-Za-z_][A-Za-z0-9_]{0,63})\]\]([\s\S]*?)\[\[\/optional\]\]/g;
const MAX_DEPTH = 10;
const MAX_LENGTH = 1_000_000;
const MAX_COMPONENTS = 2000;

const own = <T>(record: Record<string, T>, key: string): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);

// ---- condition expressions ----

type Value = string | number | boolean | undefined;

/** Evaluates a condition. Any undefined variable makes the whole condition false (E19). */
export function evaluateCondition(expression: string, variables: Record<string, string>): { value: boolean; undefinedVariables: string[]; error?: string } {
  const undefinedVariables: string[] = [];
  try {
    if (expression.length > 500) throw new Error('Expression is too long');
    const tokens: string[] = [];
    const lexer = /\s*(\|\||&&|==|!=|<=|>=|<|>|!|\(|\)|'[^']*'|"[^"]*"|-?\d+(?:\.\d+)?|[A-Za-z_][A-Za-z0-9_]*)/y;
    const source = expression.trimEnd();
    while (lexer.lastIndex < source.length) {
      const match = lexer.exec(source);
      if (!match) throw new Error('Unexpected character in expression');
      tokens.push(match[1]!);
    }
    let at = 0;
    const take = (...options: string[]) => (at < tokens.length && options.includes(tokens[at]!) ? tokens[at++] : undefined);
    const truthy = (v: Value) => !(v === undefined || v === false || v === '' || v === 'false' || v === '0' || v === 0);
    const primary = (): Value => {
      if (take('(')) {
        const inner = or();
        if (!take(')')) throw new Error('Missing )');
        return inner;
      }
      const token = tokens[at++];
      if (token === undefined) throw new Error('Unexpected end of expression');
      if (token.startsWith("'") || token.startsWith('"')) return token.slice(1, -1);
      if (/^-?\d/.test(token)) return Number(token);
      if (token === 'true' || token === 'false') return token === 'true';
      if (!VARIABLE_NAME.test(token) || ['and', 'or', 'not', 'contains'].includes(token)) throw new Error(`Unexpected ${token}`);
      const value = own(variables, token);
      if (value === undefined) undefinedVariables.push(token);
      return value;
    };
    const comparison = (): Value => {
      const left = primary();
      const op = take('==', '!=', '<', '<=', '>', '>=', 'contains');
      if (!op) return left;
      const right = primary();
      if (op === 'contains') return String(left ?? '').includes(String(right ?? ''));
      const numeric = [left, right].every((v) => v !== undefined && typeof v !== 'boolean' && String(v).trim() !== '' && !Number.isNaN(Number(v)));
      const a = numeric ? Number(left) : String(left);
      const b = numeric ? Number(right) : String(right);
      if (op === '==') return a === b;
      if (op === '!=') return a !== b;
      if (op === '<') return a < b;
      if (op === '<=') return a <= b;
      if (op === '>') return a > b;
      return a >= b;
    };
    const not = (): Value => (take('!', 'not') ? !truthy(not()) : comparison());
    const and = (): Value => {
      let left = not();
      while (take('&&', 'and')) {
        const right = not();
        left = truthy(left) && truthy(right);
      }
      return left;
    };
    function or(): Value {
      let left = and();
      while (take('||', 'or')) {
        const right = and();
        left = truthy(left) || truthy(right);
      }
      return left;
    }
    const result = or();
    if (at !== tokens.length) throw new Error(`Unexpected ${tokens[at]}`);
    return { value: undefinedVariables.length === 0 && truthy(result), undefinedVariables };
  } catch (error) {
    return { value: false, undefinedVariables, error: (error as Error).message };
  }
}

// ---- assembly ----

/** Values of declared variables: supplied values win over defaults. */
export function withDefaults(variables: Record<string, string>, declared: Variable[] = []): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  for (const v of declared) if (v.default !== undefined) out[v.name] = v.default;
  return Object.assign(out, variables);
}

export function compose(components: Component[], variables: Record<string, string>, library: ComposeLibrary, declared: Variable[] = []): ComposeResult {
  const values = withDefaults(variables, declared);
  const errors: ComposeIssue[] = [];
  const warnings: ComposeIssue[] = [];
  const missing: MissingParameter[] = [];
  const included: string[] = [];
  const requirements: { id: string; requires: string }[] = [];
  let count = 0;
  let size = 0;

  const emit = (text: string): string => {
    size += text.length;
    return text;
  };
  const overBudget = () => {
    if (count <= MAX_COMPONENTS && size <= MAX_LENGTH) return false;
    if (!errors.some((e) => e.message === 'Assembled prompt is too large')) errors.push({ componentId: null, message: 'Assembled prompt is too large' });
    return true;
  };

  const applyOptional = (text: string, scope: Record<string, string>) =>
    text.replace(OPTIONAL_BLOCK, (_all, name: string, inner: string) => (['false', '0', ''].includes(own(scope, name) ?? 'true') ? '' : inner));

  const substitute = (text: string, scope: Record<string, string>, componentId: string | null): string =>
    text.replace(TOKEN, (token, snippetId: string | undefined, name: string | undefined) => {
      if (snippetId !== undefined) return snippet(snippetId, {}, scope, componentId);
      const value = own(scope, name!);
      if (value !== undefined) return value;
      warnings.push({ componentId, message: `Variable ${name} has no value` });
      return token;
    });

  const snippet = (id: string, params: Record<string, string>, scope: Record<string, string>, componentId: string | null): string => {
    const found = library.snippet(id);
    if (!found) {
      errors.push({ componentId, message: `Snippet ${id} not found` });
      return '';
    }
    const local: Record<string, string> = Object.assign(Object.create(null), scope);
    for (const parameter of found.parameters) {
      const given = own(params, parameter.name);
      const value = given !== undefined && given !== '' ? substitute(given, scope, componentId) : (own(scope, parameter.name) ?? parameter.default);
      if (value === undefined) {
        missing.push({ componentId, snippetId: id, parameter: parameter.name });
        errors.push({ componentId, message: `Missing snippet parameter ${parameter.name}` });
        delete local[parameter.name];
      } else local[parameter.name] = value;
    }
    // One pass only: snippet references inside a snippet are not expanded, so they cannot recurse.
    return applyOptional(found.body, local).replace(TOKEN, (token, ref: string | undefined, name: string | undefined) =>
      ref === undefined ? (own(local, name!) ?? token) : token,
    );
  };

  const walk = (list: Component[], scope: Record<string, string>, stack: string[]): string => {
    const parts: string[] = [];
    for (const component of list) {
      count += 1;
      if (overBudget() || stack.length > MAX_DEPTH) break;
      const id = component.id;
      let text = '';
      if (component.kind === 'conditional') {
        const result = evaluateCondition(component.condition ?? '', scope);
        for (const name of result.undefinedVariables) warnings.push({ componentId: id, message: `Condition uses undefined variable ${name}` });
        if (result.error) errors.push({ componentId: id, message: `Invalid condition: ${result.error}` });
        if (!result.value) continue;
      }
      included.push(id);
      if (component.requires) requirements.push({ id, requires: component.requires });
      if (component.kind === 'text') text = emit(substitute(applyOptional(component.text ?? '', scope), scope, id));
      else if (component.kind === 'snippet') text = emit(snippet(component.refId ?? '', component.params ?? {}, scope, id));
      else if (component.kind === 'conditional') text = walk(component.children ?? [], scope, stack);
      else if (component.kind === 'group') {
        const children = component.children?.length ? component.children : component.refId ? library.group(component.refId) : [];
        if (!children) errors.push({ componentId: id, message: 'Component group not found' });
        else text = walk(children, scope, component.children?.length || !component.refId ? stack : [...stack, `group:${component.refId}`]);
      } else {
        const ref = component.refId ?? '';
        const template = library.template(ref);
        if (!template) errors.push({ componentId: id, message: `Template ${ref} not found` });
        else if (stack.includes(ref)) errors.push({ componentId: id, message: `Template cycle: ${[...stack, ref].join(' -> ')}` });
        else if (stack.length >= MAX_DEPTH) errors.push({ componentId: id, message: 'Templates are nested too deeply' });
        else {
          const inner = withDefaults(scope, []);
          for (const v of template.variables ?? []) if (own(inner, v.name) === undefined && v.default !== undefined) inner[v.name] = v.default;
          text = template.components?.length
            ? walk(template.components, inner, [...stack, ref])
            : emit(substitute(applyOptional(template.body, inner), inner, id));
        }
      }
      if (text) parts.push(text);
    }
    return parts.join('\n\n');
  };

  const text = walk(components, values, []);
  const present = new Set(included);
  for (const { id, requires } of requirements) {
    if (!present.has(requires)) errors.push({ componentId: id, message: `Requires component ${requires}, which is not included` });
  }
  return { text, errors, warnings, missing, included };
}
