/**
 * Keys start with the app environment (`ENVIRONMENT`), the same `<env>:` prefix as member proofs and member access.
 * Feature envs share the dev Redis, so one env never reads or closes another env's keys. A file of its own, so a
 * module can use it without loading the `ai` package (LAB-3358 chat limit, imported by the exception filter).
 */
export const keyPrefix = () => `${process.env.ENVIRONMENT ?? 'local'}:labos-agent`;
