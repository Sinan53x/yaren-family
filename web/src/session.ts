export interface SessionSnapshot {
  generation: number;
  personId: string | null;
}

let generation = 0;
let activePersonId: string | null = null;
let active = false;

export function sessionGeneration(): number {
  return generation;
}

export function captureSession(): SessionSnapshot {
  return { generation, personId: active ? activePersonId : null };
}

export function isSessionCurrent(atGeneration: number): boolean {
  return atGeneration === generation;
}

export function hasActiveSession(): boolean {
  return active;
}

export function beginSession(personId: string): void {
  if (!active || activePersonId !== personId) generation++;
  active = true;
  activePersonId = personId;
}

export function endSession(): void {
  generation++;
  active = false;
  activePersonId = null;
}

export class StaleSessionError extends Error {
  constructor() {
    super("Diese Anmeldung ist nicht mehr aktuell.");
    this.name = "StaleSessionError";
  }
}

export function isStaleSessionError(e: unknown): e is StaleSessionError {
  return e instanceof StaleSessionError;
}
