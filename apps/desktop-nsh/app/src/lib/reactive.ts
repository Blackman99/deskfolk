/**
 * Svelte 5's runes on NSH's signals, so the messenger's stores (`*.svelte.ts`) run here with their
 * logic unchanged (`scripts/port-runes.ts` rewrites the rune syntax into these):
 *
 * - `state(v)` is `$state(v)`: objects and arrays come back as deep proxies whose properties are
 *   signals, so `list.push(x)` and `row.done = true` are seen by whatever read them, as in Svelte.
 * - `rawState(v)` is `$state.raw(v)`: only replacing the value is seen.
 * - `derived(fn)` is `$derived.by(fn)` (and `$derived(expr)` as `derived(() => expr)`).
 * - `effect(fn)` is `$effect(fn)`; `untrack`, `tick` and `snapshot` (`$state.snapshot`) as in Svelte.
 */
import { batch, computed, effect as nshEffect, signal, untracked, type Signal } from "nsh";

const RAW = Symbol("deskfolk.raw");
const PROXIES = new WeakMap<object, object>();

type Box<T> = { get(): T; set(value: T): void };

function plain(value: unknown): value is Record<PropertyKey, unknown> | unknown[] {
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return true;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** `value`, deeply reactive when it is a plain object or an array; anything else as it is. */
export function deep<T>(value: T): T {
  if (!plain(value)) return value;
  if ((value as Record<PropertyKey, unknown>)[RAW]) return value;
  const known = PROXIES.get(value);
  if (known) return known as T;
  const target = value as Record<PropertyKey, unknown>;
  const sources = new Map<PropertyKey, Signal<unknown>>();
  const keys = signal(0);
  const source = (key: PropertyKey) => {
    let s = sources.get(key);
    if (!s) {
      s = signal<unknown>(untracked(() => target[key as string]), { equals: false });
      sources.set(key, s);
    }
    return s;
  };
  const proxy = new Proxy(target, {
    get(t, key, receiver) {
      if (key === RAW) return t;
      if (typeof key === "symbol") return Reflect.get(t, key, receiver);
      const own = Object.prototype.hasOwnProperty.call(t, key);
      if (!own) {
        // Array methods and the like: not state; reading an absent key still tracks its arrival.
        if (key in t) return Reflect.get(t, key, receiver);
        keys();
        return undefined;
      }
      source(key)();
      const current = t[key];
      if (plain(current)) {
        const wrapped = deep(current);
        if (wrapped !== current) t[key] = wrapped;
        return wrapped;
      }
      return current;
    },
    set(t, key, value) {
      if (typeof key === "symbol") return Reflect.set(t, key, value);
      const had = Object.prototype.hasOwnProperty.call(t, key);
      const lengthBefore = Array.isArray(t) ? t.length : 0;
      const next = deep(value);
      if (had && Object.is(t[key], next) && key !== "length") return true;
      t[key] = next;
      sources.get(key)?.set(next);
      if (Array.isArray(t) && t.length !== lengthBefore) {
        sources.get("length")?.set(t.length);
        keys.update((n) => n + 1);
      } else if (!had) {
        keys.update((n) => n + 1);
      }
      return true;
    },
    deleteProperty(t, key) {
      if (typeof key === "symbol") return Reflect.deleteProperty(t, key);
      const had = Object.prototype.hasOwnProperty.call(t, key);
      const ok = Reflect.deleteProperty(t, key);
      if (had) {
        sources.get(key)?.set(undefined);
        keys.update((n) => n + 1);
      }
      return ok;
    },
    has(t, key) {
      if (key === RAW) return true;
      keys();
      return Reflect.has(t, key);
    },
    ownKeys(t) {
      keys();
      return Reflect.ownKeys(t);
    },
  });
  PROXIES.set(value, proxy);
  return proxy as T;
}

/** A plain copy of `value` with every proxy taken off (`$state.snapshot`). */
export function snapshot<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  const raw = ((value as Record<PropertyKey, unknown>)[RAW] as T | undefined) ?? value;
  if (Array.isArray(raw)) return raw.map((item) => snapshot(item)) as T;
  if (!plain(raw)) return raw;
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(raw)) copy[key] = snapshot((raw as Record<string, unknown>)[key]);
  return copy as T;
}

/** `$state(initial)`: a value whose objects and arrays are deeply reactive. */
export function state<T>(initial: T): Box<T>;
export function state<T = undefined>(): Box<T | undefined>;
export function state<T>(initial?: T): Box<T | undefined> {
  const s = signal<T | undefined>(deep(initial), { equals: (a, b) => Object.is(a, b) });
  return { get: () => s(), set: (value) => s.set(deep(value)) };
}

/**
 * Shallow 1-level reactive proxy: only the top-level keys are tracked by signals; values stored at
 * those keys stay raw plain objects/arrays. Used by {@link reconciledState} for `Snapshot`, where
 * every array/record below the top is replaced immutably on change — avoiding tens of thousands of
 * nested `Proxy` + `Map` + `Signal` allocations in QuickJS.
 */
function shallow<T>(value: T): T {
  if (!plain(value) || Array.isArray(value)) return value;
  const target = (((value as Record<PropertyKey, unknown>)[RAW] as Record<PropertyKey, unknown> | undefined) ?? value) as Record<PropertyKey, unknown>;
  const sources = new Map<PropertyKey, Signal<unknown>>();
  const keys = signal(0);
  const source = (key: PropertyKey) => {
    let s = sources.get(key);
    if (!s) {
      s = signal<unknown>(untracked(() => target[key as string]), { equals: false });
      sources.set(key, s);
    }
    return s;
  };
  const proxy = new Proxy(target, {
    get(t, key, receiver) {
      if (key === RAW) return t;
      if (typeof key === "symbol") return Reflect.get(t, key, receiver);
      const own = Object.prototype.hasOwnProperty.call(t, key);
      if (!own) {
        if (key in t) return Reflect.get(t, key, receiver);
        keys();
        return undefined;
      }
      source(key)();
      return t[key];
    },
    set(t, key, next) {
      if (typeof key === "symbol") return Reflect.set(t, key, next);
      const had = Object.prototype.hasOwnProperty.call(t, key);
      if (had && Object.is(t[key], next)) return true;
      t[key] = next;
      sources.get(key)?.set(next);
      if (!had) keys.update((n) => n + 1);
      return true;
    },
    deleteProperty(t, key) {
      if (typeof key === "symbol") return Reflect.deleteProperty(t, key);
      const had = Object.prototype.hasOwnProperty.call(t, key);
      const ok = Reflect.deleteProperty(t, key);
      if (had) {
        sources.get(key)?.set(undefined);
        keys.update((n) => n + 1);
      }
      return ok;
    },
    has(t, key) {
      if (key === RAW) return true;
      keys();
      return Reflect.has(t, key);
    },
    ownKeys(t) {
      keys();
      return Reflect.ownKeys(t);
    },
  });
  return proxy as T;
}

/**
 * A `state()` holding an object that is replaced whole as a rule (the runtime's snapshot: every event
 * returns a new one that shares what did not change), written into the object it holds instead: only
 * the top keys whose value is not the same object are set. Replacing the whole object ran everything
 * that read any of it; this runs only the readers of the keys that changed — on QuickJS that was 28–64
 * ms of JSX bindings per event, whatever the event was.
 *
 * Below the top, values stay raw (no recursive `Proxy` wrapping): a changed array or record arrives
 * as a new object, as before, so the caches that tell a change by identity (`transcript.ts`'s sorted
 * messages, `chat-view.ts`'s lookup, NSH's `List`) keep working while eliminating per-message Proxy
 * and Signal overhead in QuickJS.
 */
export function reconciledState<T extends object>(initial: T): Box<T> {
  const s = signal<T>(shallow(initial), { equals: (a, b) => Object.is(a, b) });
  return {
    get: () => s(),
    set: (value) => {
      const held = untracked(s);
      if (!plain(value) || Array.isArray(value) || !plain(held) || Array.isArray(held) || Object.is(held, value)) {
        s.set(shallow(value));
        return;
      }
      // Untracked: an effect that writes the value must not come to depend on the keys written.
      batch(() => untracked(() => assignChanged(held as Record<string, unknown>, value as Record<string, unknown>)));
    },
  };
}

/** Sets on the shallow proxy `target` the keys of `next` whose value is not the same object, and drops the ones `next` lacks. */
function assignChanged(target: Record<string, unknown>, next: Record<string, unknown>): void {
  const held = (target as Record<PropertyKey, unknown>)[RAW] as Record<string, unknown>;
  for (const key of Object.keys(next)) if (!Object.is(held[key], next[key])) target[key] = next[key];
  for (const key of Object.keys(held)) if (!Object.prototype.hasOwnProperty.call(next, key)) delete target[key];
}

/** `$state.raw(initial)`: only a new value is seen. */
export function rawState<T>(initial: T): Box<T>;
export function rawState<T = undefined>(): Box<T | undefined>;
export function rawState<T>(initial?: T): Box<T | undefined> {
  const s = signal<T | undefined>(initial, { equals: (a, b) => Object.is(a, b) });
  return { get: () => s(), set: (value) => s.set(value) };
}

/** `$derived.by(fn)`. */
export function derived<T>(fn: () => T): { get(): T } {
  // Svelte's `$derived` is lazy: nothing runs until something reads it, so a class field may read
  // what the constructor sets after it. NSH's `computed` runs at once. This one runs `fn` only once
  // asked, through a signal its first run reads; the computed is still made here, so it has the
  // owner `derived` was called under (a store's, a component's), not whatever first reads it.
  const asked = signal(false);
  const c = computed(() => (asked() ? fn() : undefined));
  return {
    get: () => {
      if (!untracked(asked)) asked.set(true);
      return c() as T;
    },
  };
}

/** `$effect(fn)`. */
export function effect(fn: () => void | (() => void)): void {
  nshEffect(fn);
}

/** `untrack` from `svelte`. */
export function untrack<T>(fn: () => T): T {
  return untracked(fn);
}

/** `tick` from `svelte`: settles once the changes made so far have run their effects. */
export function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** `onMount` from `svelte`, outside a component: runs at once (a store has no mount). */
export function onMount(fn: () => void | (() => void)): void {
  queueMicrotask(() => void fn());
}
