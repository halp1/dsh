/** DSH 0.3 replaced `schemas()` with root registries that list whole definitions. */
export const hasRootRegistry = (tools) => typeof tools.schemas !== 'function' && typeof tools.getAll === 'function';

/**
 * Model-facing schemas a scope sees.
 * @param tools - the host's tool service.
 * @param scope - viewing agent, or undefined for the global view.
 * @param context - assembly context carrying the step's captured tools.
 */
export function toolSchemas(tools, scope, context = {}) {
  if (!hasRootRegistry(tools)) return tools.schemas(scope, context.toolSet);
  const definitions = context.toolStep?.declarations ?? tools.getAll(scope);
  return definitions.map(({ name, description, parameters, deferLoading }) => ({
    name, description, parameters: structuredClone(parameters), ...deferLoading === true ? { deferLoading } : {},
  }));
}
