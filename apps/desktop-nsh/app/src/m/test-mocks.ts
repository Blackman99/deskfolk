import { ApiBase } from "./api-base.ts";

/**
 * A runtime's api from the few methods a test writes. It keeps the clients' shared methods
 * (`ApiBase`), so a test that answers `get` or `patch` still sees the path and body the runtime sends.
 */
export function fakeApi<T extends object>(methods: T): T {
  return Object.setPrototypeOf(methods, ApiBase.prototype);
}
