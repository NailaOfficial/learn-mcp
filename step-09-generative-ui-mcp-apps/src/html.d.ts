// Wrangler bundles .html imports as plain text (the built widgets, see widgets.ts).
declare module "*.html" {
  const text: string;
  export default text;
}
