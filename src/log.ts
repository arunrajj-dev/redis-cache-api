import { AsyncLocalStorage } from 'node:async_hooks';

export const requestContext = new AsyncLocalStorage<string>();
export type Logger = (event: string, fields?: Record<string, unknown>) => void;
export const log: Logger = (event, fields) => {
  console.log(
    JSON.stringify({
      time: new Date().toISOString(),
      event,
      requestId: requestContext.getStore(),
      ...fields,
    }),
  );
};
