/**
 * A small checker for what arrives over a boundary helm does not trust: a
 * page's WebSocket messages, a provider's tool-socket lines.
 *
 * Why not pick fields by hand: a hand-written parser drifts from the type it
 * produces. A field added to a command but not to its parser never reaches
 * the host, and nothing says so (five commands the page sent were refused as
 * unknown that way). Here each message's shape is declared once, as a
 * `Shape<T>` of the type it must produce: the compiler refuses a shape that
 * misses one of the type's fields, names one it does not have, or checks a
 * field into the wrong type.
 *
 * Why not zod (already a dependency, for the Agent SDK): its `ZodType<T>`
 * checks only that what it outputs fits `T`, so an optional field missing from
 * the schema is silently stripped. And the types stay where they are, in
 * `src/host/types.ts`, rather than being re-derived from schemas.
 *
 * Every check throws a `SchemaError` naming the field's path; nothing is
 * coerced except where a schema says so (`flag`, `trueOrAbsent`).
 */

export class SchemaError extends Error {}

/** Checks an unknown value into a `T`, or throws naming `path`. */
export interface Schema<T> {
  parse(value: unknown, path: string): T;
}

export type Infer<S> = S extends Schema<infer T> ? T : never;

/** A schema for each field of `T`: every one, and no other. */
export type Shape<T> = { [P in keyof T]-?: Schema<T[P]> };

function fail(path: string, what: string): never {
  throw new SchemaError(`${path || "value"} must be ${what}`);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function join(path: string, key: string | number): string {
  return typeof key === "number"
    ? `${path}[${key}]`
    : path
    ? `${path}.${key}`
    : key;
}

/** A string of at most `max` characters; with `nonEmpty`, not "". */
export function text(
  max = 1000,
  options: { nonEmpty?: boolean } = {},
): Schema<string> {
  return {
    parse(value, path) {
      if (typeof value !== "string" || value.length > max) {
        fail(path, `a string of at most ${max} characters`);
      }
      if (options.nonEmpty && !value) fail(path, "a non-empty string");
      return value;
    },
  };
}

/** A whole number, at least `min` (0 unless said) and at most `max`. */
export function int(
  options: { min?: number; max?: number } = {},
): Schema<number> {
  const min = options.min ?? 0;
  const max = options.max ?? Number.MAX_SAFE_INTEGER;
  return {
    parse(value, path) {
      if (
        typeof value !== "number" || !Number.isInteger(value) ||
        value < min || value > max
      ) {
        fail(
          path,
          options.max === undefined
            ? `a whole number of at least ${min}`
            : `a whole number from ${min} to ${max}`,
        );
      }
      return value;
    },
  };
}

/** A finite number greater than 0: a time in ms, say. */
export const positive: Schema<number> = {
  parse(value, path) {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      fail(path, "a number greater than 0");
    }
    return value;
  },
};

export const bool: Schema<boolean> = {
  parse(value, path) {
    if (typeof value !== "boolean") fail(path, "true or false");
    return value;
  },
};

/** True only for `true`; anything else, or nothing, is false. */
export const flag: Schema<boolean> = {
  parse: (value) => value === true,
};

/** `true` for `true`; anything else leaves the field out. */
export const trueOrAbsent: Schema<true | undefined> = {
  parse: (value) => value === true ? true : undefined,
};

/** One of a few literal values. */
export function oneOf<const T extends string | number>(
  values: readonly T[],
): Schema<T> {
  return {
    parse(value, path) {
      const found = values.find((each) => each === value);
      if (found === undefined) fail(path, `one of ${values.join(", ")}`);
      return found;
    },
  };
}

/** Absent or null is left out; anything else must pass `schema`. */
export function optional<T>(schema: Schema<T>): Schema<T | undefined> {
  return {
    parse: (value, path) =>
      value === undefined || value === null
        ? undefined
        : schema.parse(value, path),
  };
}

/** Absent is left out; anything else, null too, must pass `schema`. */
export function undefinedOr<T>(schema: Schema<T>): Schema<T | undefined> {
  return {
    parse: (value, path) =>
      value === undefined ? undefined : schema.parse(value, path),
  };
}

/** Null stays null; anything else must pass `schema`. */
export function nullable<T>(schema: Schema<T>): Schema<T | null> {
  return {
    parse: (value, path) => value === null ? null : schema.parse(value, path),
  };
}

/** A value that fails `schema` is left out rather than refused. */
export function lenient<T>(schema: Schema<T>): Schema<T | undefined> {
  return {
    parse(value, path) {
      try {
        return schema.parse(value, path);
      } catch (error) {
        if (error instanceof SchemaError) return undefined;
        throw error;
      }
    },
  };
}

/** A list of at most `max` items, each passing `item`. */
export function list<T>(item: Schema<T>, max: number): Schema<T[]> {
  return {
    parse(value, path) {
      if (!Array.isArray(value) || value.length > max) {
        fail(path, `a list of at most ${max}`);
      }
      return value.map((each, index) => item.parse(each, join(path, index)));
    },
  };
}

/** A map of string keys, at most `max`, each value passing `item`. */
export function dict<T>(
  item: Schema<T>,
  max = 1000,
): Schema<Record<string, T>> {
  return {
    parse(value, path) {
      if (!isRecord(value)) fail(path, "an object");
      const entries = Object.entries(value);
      if (entries.length > max) fail(path, `an object of at most ${max} keys`);
      return Object.fromEntries(
        entries.map(([key, each]) => [key, item.parse(each, join(path, key))]),
      );
    },
  };
}

/** Any object, taken as it is: the receiver checks what is in it. */
export const anyRecord: Schema<Record<string, unknown>> = {
  parse(value, path) {
    if (!isRecord(value)) fail(path, "an object");
    return value;
  },
};

/**
 * A field only helm itself sets: whatever the sender put there is dropped.
 * Naming it keeps the shape total, so leaving a field out is a decision.
 */
export const notFromSender: Schema<undefined> = { parse: () => undefined };

/** Any value at all, unchecked: the receiver checks it. */
export const unknownValue: Schema<unknown> = { parse: (value) => value };

/**
 * An object with exactly the fields `shape` names, each checked. Fields that
 * come out undefined are left out; fields the shape does not name are
 * dropped.
 */
export function object<T>(shape: Shape<T>): Schema<T> {
  const keys = Object.keys(shape) as (keyof T & string)[];
  return {
    parse(value, path) {
      if (!isRecord(value)) fail(path, "an object");
      const out: Record<string, unknown> = {};
      for (const key of keys) {
        const parsed = shape[key].parse(value[key], join(path, key));
        if (parsed !== undefined) out[key] = parsed;
      }
      return out as T;
    },
  };
}

/** `schema`, then `refine` over its result: to check fields against each other. */
export function refine<T, U = T>(
  schema: Schema<T>,
  refine: (value: T, path: string) => U,
): Schema<U> {
  return {
    parse: (value, path) => refine(schema.parse(value, path), path),
  };
}

/** Throws the schema error `path must be what`. */
export function refuse(path: string, what: string): never {
  fail(path, what);
}
