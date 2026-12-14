/**
 * Preview-only Babel plugin.
 *
 * Stamps every JSX element in Eclipse source files with a source anchor
 * (`data-ecs-source="src/...:line:column"`). The attribute is added to both host
 * elements and component usages: components that spread props forward it to the
 * DOM (Base UI Button, Card, ...), which is exactly what lets ECS map the
 * rendered element to the source expression that produced its className.
 *
 * It runs only inside the Vite preview harness and never in Eclipse's build.
 */
const path = require('node:path');

module.exports = function ecsAnchorPlugin(api, options) {
  const t = api.types;
  const sourceRoot = path.resolve(options.sourceRoot || process.cwd());
  const relativeRoot = options.relativeRoot ? path.resolve(options.relativeRoot) : sourceRoot;

  return {
    name: 'ecs-preview-anchor',
    visitor: {
      JSXOpeningElement(nodePath, state) {
        const filename = state.filename || (state.file && state.file.opts && state.file.opts.filename) || '';
        if (!filename) return;
        const abs = path.resolve(filename);
        const lowerAbs = abs.toLowerCase();
        const lowerRoot = sourceRoot.toLowerCase();
        if (process.env.ECS_DEBUG_ANCHOR) console.error('[ecs-anchor]', abs);
        if (lowerAbs.startsWith(path.join(lowerRoot, 'node_modules'))) return;
        if (!lowerAbs.startsWith(lowerRoot + path.sep)) return;
        // Never anchor the harness itself, only Eclipse source.
        if (options.skipDir && lowerAbs.startsWith(path.resolve(options.skipDir).toLowerCase() + path.sep)) return;

        const attributes = nodePath.node.attributes;
        if (attributes.some((attr) => t.isJSXAttribute(attr) && t.isJSXIdentifier(attr.name) && attr.name.name === 'data-ecs-source')) return;

        const nameNode = nodePath.node.name;
        if (t.isJSXNamespacedName(nameNode)) return;
        if (t.isJSXIdentifier(nameNode) && (nameNode.name === 'Fragment' || nameNode.name === 'React.Fragment')) return;

        const loc = nodePath.node.loc && nodePath.node.loc.start;
        if (!loc) return;
        const rel = path.relative(relativeRoot, abs).replace(/\\/g, '/');
        const anchor = `${rel}:${loc.line}:${loc.column + 1}`;
        attributes.push(t.jsxAttribute(t.jsxIdentifier('data-ecs-source'), t.stringLiteral(anchor)));
      },
    },
  };
};
