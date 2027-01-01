const noopSpan = {
  end() {},
  setStatus() {},
  setAttribute() {},
  setAttributes() {},
  recordException() {},
  addEvent() {},
  updateName() {},
  spanContext() {
    return { traceId: "", spanId: "" };
  },
};

const tracer = {
  startSpan: () => noopSpan,
  startActiveSpan: (name: string, fn: (...args: unknown[]) => unknown, ...args: unknown[]) => fn(...args),
};

export const trace = {
  getTracer: () => tracer,
  getSpan: () => undefined,
  setSpan: (ctx: unknown) => ctx,
  getTracerProvider: () => ({ getTracer: () => tracer }),
};

export const context = {
  active: () => ({}),
  with: (_ctx: unknown, fn: (...args: unknown[]) => unknown, ...args: unknown[]) => fn(...args),
  bind: (_ctx: unknown, fn: (...args: unknown[]) => unknown) => fn,
};

export const propagation = {
  inject: () => {},
  extract: () => ({}),
  getBaggage: () => undefined,
};

export const SpanStatusCode = { UNSET: 0, OK: 1, ERROR: 2 };
