// Wrangler bundles .html imports as plain text (the built widgets, see widgets.ts).
declare module "*.html" {
  const text: string;
  export default text;
}

// Tests only: Vite reads the sample CSV as text with ?raw (test/worker/imports.test.ts).
declare module "*.csv?raw" {
  const text: string;
  export default text;
}
