import catalogue from "./refusals.generated.json";

/** Why the platform said no, as the API's `error.refusal` sends it: a key and its values. */
export interface Refusal {
  key: string;
  params: Record<string, string>;
}

/** The API writes its message in English and leaves the translation to the client. */
export function refusalFrom(body: unknown): Refusal | undefined {
  const error = (body as { error?: unknown } | undefined)?.error;
  const refusal = (error as { refusal?: unknown } | undefined)?.refusal;
  const { key, params } = (refusal ?? {}) as { key?: unknown; params?: unknown };
  if (typeof key !== "string") return undefined;
  const values = params && typeof params === "object" ? Object.entries(params) : [];
  return { key, params: Object.fromEntries(values.map(([k, v]) => [k, String(v)])) };
}

/**
 * The sentence in the editor's language, or undefined when this version does not carry it (the
 * caller then shows the API's English). The words are the dashboard's own, copied by
 * `scripts/refusals.mjs`.
 */
export function refusalText(refusal: Refusal | undefined, language: string): string | undefined {
  if (!refusal) return undefined;
  const words = (catalogue as Record<string, Record<string, string>>)[
    language.toLowerCase().split("-")[0] ?? ""
  ];
  const template = words?.[refusal.key];
  if (!template) return undefined;
  const text = template.replace(/\{(\w+)\}/g, (hole, name: string) => refusal.params[name] ?? hole);
  // A value this version does not know about: the English sentence is whole, this one is not.
  return /\{\w+\}/.test(text) ? undefined : text;
}
