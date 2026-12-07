const MOCKS = { herdr: "herdr.mjs", "gpui-kit": "gpui-kit.mjs", "gpui-base": "gpui-base.mjs" };
export async function resolve(specifier, context, next) {
  if (MOCKS[specifier]) return { url: new URL(`./mocks/${MOCKS[specifier]}`, import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
}
