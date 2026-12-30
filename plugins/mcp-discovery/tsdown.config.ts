import { dshPluginBuild } from '../../tsdown.plugin.ts';

const [node, client] = dshPluginBuild({
  id: 'dsh-plugin-mcp-discovery',
  clientEntry: 'src/client/index.tsx',
  nodeEntry: 'src/index.js',
});

export default [{ ...node, entry: ['src/index.js', 'src/lazy-start.js'] }, client];
