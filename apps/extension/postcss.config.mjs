// Tailwind runs through PostCSS so it also processes `styles.css?inline`,
// the string we inject into the closed shadow root.
export default { plugins: { "@tailwindcss/postcss": {} } };
