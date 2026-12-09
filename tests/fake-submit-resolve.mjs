export function resolve(specifier, context, nextResolve) {
  if (specifier === './browser-adapter.mjs' && context.parentURL?.endsWith('/next/server.mjs')) {
    return { url: new URL('./fake-submit-adapter.mjs', import.meta.url).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
