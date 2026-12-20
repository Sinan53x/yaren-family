import type { Person } from "../../../shared/types";

/** What every mock module gets from dev-mock.ts. */
export interface MockCtx {
  me: () => Person; // throws 401 when signed out
  people: Person[];
  setPerson: (p: Person) => void;
  sleep: (ms: number) => Promise<void>;
  offline: boolean; // ?offline=1
  params: URLSearchParams;
}
