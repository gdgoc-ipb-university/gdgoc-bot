/**
 * Checks for JSON the bot didn't write. Each check builds a new, frozen value from the
 * fields it knows, so nothing unchecked reaches the code that uses it, and throws a
 * `ShapeError` naming the path, never the value it found.
 */
export type Check<T> = (value: unknown, path: string) => T;
export type Checked<C> = C extends Check<infer T> ? T : never;

export class ShapeError extends Error {
  constructor(path: string, expected: string) {
    super(`${path || "the response"} is not ${expected}`);
    this.name = "ShapeError";
  }
}

const is =
  <T>(expected: string, test: (value: unknown) => boolean): Check<T> =>
  (value, path) => {
    if (!test(value)) throw new ShapeError(path, expected);
    return value as T;
  };

export const string = is<string>("a string", (value) => typeof value === "string");
export const number = is<number>("a number", (value) => typeof value === "number" && Number.isFinite(value));
export const boolean = is<boolean>("true or false", (value) => typeof value === "boolean");
/** A WIB calendar day, as the site writes days. */
export const day = is<string>("a YYYY-MM-DD day", (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value));
/** An absolute http(s) link, safe to put in an embed. */
export const link = is<string>("an http(s) URL", (value) => {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const { protocol } = new URL(value);
  return protocol === "https:" || protocol === "http:";
});

export const oneOf = <const T extends string>(...values: T[]): Check<T> =>
  is<T>(`one of ${values.join(", ")}`, (value) => values.includes(value as T));

export const nullable =
  <T>(check: Check<T>): Check<T | null> =>
  (value, path) =>
    value === null ? null : check(value, path);

/** A field the response may leave out. */
export const optional =
  <T>(check: Check<T>): Check<T | undefined> =>
  (value, path) =>
    value === undefined ? undefined : check(value, path);

export const array =
  <T>(check: Check<T>): Check<readonly T[]> =>
  (value, path) => {
    if (!Array.isArray(value)) throw new ShapeError(path, "an array");
    return Object.freeze(value.map((item, i) => check(item, `${path}[${i}]`)));
  };

export const object =
  <S extends Record<string, Check<unknown>>>(shape: S): Check<{ readonly [K in keyof S]: Checked<S[K]> }> =>
  (value, path) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ShapeError(path, "an object");
    const result: Record<string, unknown> = {};
    for (const [key, check] of Object.entries(shape)) {
      result[key] = check((value as Record<string, unknown>)[key], path ? `${path}.${key}` : key);
    }
    return Object.freeze(result) as { readonly [K in keyof S]: Checked<S[K]> };
  };
