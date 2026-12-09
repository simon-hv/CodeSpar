export interface IdGenerator {
  next(prefix: string): string;
}

/** Sequential, zero-padded ids (`inv_000042`): they sort lexicographically in creation order. */
export function sequentialIds(): IdGenerator {
  const counters = new Map<string, number>();
  return {
    next(prefix) {
      const n = (counters.get(prefix) ?? 0) + 1;
      counters.set(prefix, n);
      return `${prefix}_${String(n).padStart(6, '0')}`;
    },
  };
}
