/** Injection token for the process-wide pg Pool. Only infrastructure code may inject it. */
export const PG_POOL = Symbol('PG_POOL');
