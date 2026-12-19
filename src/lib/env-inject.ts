export type EnvMap = Record<string, string>;

/**
 * Safely serialize an object for embedding inside a `<script>` element.
 * Escapes characters that can break out of a script context.
 */
export function escapeJsonForScript(value: unknown): string {
  const json = JSON.stringify(value ?? {});
  return json
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Build the inline script snippet that injects `window.__ENV__`.
 */
export function buildEnvScript(env: EnvMap): string {
  return `<script>window.__ENV__ = Object.assign(window.__ENV__ || {}, ${escapeJsonForScript(env)});</script>`;
}

/**
 * Inject `window.__ENV__` into an HTML document.
 * Inserts before `</head>` when present, otherwise prepends to the document.
 */
export function injectEnvIntoHtml(html: string, env: EnvMap): string {
  const snippet = buildEnvScript(env);
  const headClose = /<\/head\s*>/i.exec(html);
  if (headClose && headClose.index !== undefined) {
    return (
      html.slice(0, headClose.index) +
      snippet +
      html.slice(headClose.index)
    );
  }
  return snippet + html;
}

/**
 * Generate the root `env.js` file contents.
 */
export function generateEnvJs(env: EnvMap): string {
  return `window.__ENV__ = Object.assign(window.__ENV__ || {}, ${escapeJsonForScript(env)});\n`;
}
