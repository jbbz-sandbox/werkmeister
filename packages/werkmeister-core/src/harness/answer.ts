/** Reading a model's answer out of its text, for every harness: names none, so any adapter may import it. */
import AjvModule from "ajv";
import { WorkspaceError } from "../errors.js";

// ajv is CJS: under Node ESM the default import is the module object, and under esbuild it's the class.
const Ajv = ((AjvModule as unknown as { default?: unknown }).default ??
  AjvModule) as typeof AjvModule;

/** Pull the rewrite out of the model's tagged output; fall back to the whole text. */
export function extractResult(out: string): string {
  const m = out.match(/<result>\s*([\s\S]*?)\s*<\/result>/i);
  return (m ? m[1] : out).trim();
}

/**
 * Slice a `{…}` (possibly fenced) JSON object out of free-form model output.
 * The outermost braces win when they parse, so a fence inside a JSON string
 * value (a starting prompt with a ```bash block) isn't mistaken for the answer.
 */
export function extractJson(out: string): string | null {
  const slice = (s: string): string | null => {
    const start = s.indexOf("{");
    const end = s.lastIndexOf("}");
    return start !== -1 && end > start ? s.slice(start, end + 1) : null;
  };
  const whole = slice(out);
  if (whole) {
    try {
      JSON.parse(whole);
      return whole;
    } catch {
      // fall through to a fenced block
    }
  }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(out);
  return fenced ? slice(fenced[1]) : whole;
}

/** *prompt* with *schema* written into it, for a harness that can't enforce one itself. */
export function schemaPrompt(prompt: string, schema: Record<string, unknown>): string {
  return (
    `${prompt}\n\nAnswer with one JSON object and nothing else. ` +
    `It must match this JSON Schema:\n${JSON.stringify(schema)}`
  );
}

/** The JSON object in *text*, checked against *schema*; *who* names the harness in the error. */
export function checkedAnswer(
  text: string,
  schema: Record<string, unknown>,
  who: string,
): Record<string, unknown> {
  const unusable = (reason: string) =>
    new WorkspaceError(`${who} gave no usable answer: ${reason}`);
  const json = extractJson(text);
  if (!json) throw unusable("no JSON object in it");
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (e) {
    throw unusable((e as Error).message);
  }
  const ajv = new Ajv();
  if (!ajv.validate(schema, value)) throw unusable(ajv.errorsText(ajv.errors));
  return value as Record<string, unknown>;
}
