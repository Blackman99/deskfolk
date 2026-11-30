/**
 * A "Copied" mark that shows for a moment after a copy and then goes (1.8 s, as a conversation's
 * copy does), one at a time per owner: a new copy restarts it, `clear` takes it away now, and the
 * component that made it going away stops its timer. `T` names what was copied, for a list of
 * buttons that share one mark (the relay guide's blocks). Call while a component renders.
 */
import { cleanup, signal } from "nsh";

export const COPIED_MS = 1800;

export type CopiedMark<T> = {
  /** What was copied last, while its mark shows; null otherwise. Reactive. */
  shown(): T | null;
  mark(value: T): void;
  clear(): void;
};

export function copiedMark<T = true>(ms = COPIED_MS): CopiedMark<T> {
  const value = signal<T | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => clearTimeout(timer));
  return {
    shown: () => value(),
    mark(next) {
      clearTimeout(timer);
      value.set(next);
      timer = setTimeout(() => value.set(null), ms);
    },
    clear() {
      clearTimeout(timer);
      value.set(null);
    },
  };
}
