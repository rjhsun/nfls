import { defineConfig } from "vite";

// Relative paths let the site work in any folder, such as https://name.github.io/nfls/.
export default defineConfig(({ mode }) => ({
  base: "./",
  json: { stringify: false },
  build: {
    modulePreload: false,
    // A page opened from the disk can't load more scripts, so there everything goes into one.
    ...(mode === "one-file" && { outDir: "node_modules/.one-file", rolldownOptions: { output: { codeSplitting: false } } }),
  },
}));
