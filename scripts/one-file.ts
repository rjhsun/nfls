/** Packs the built site into one page that can be opened by double-clicking it. Run with: npm run one-file */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const built = join(root, "node_modules", ".one-file");
const read = (path: string) => readFileSync(join(built, path), "utf8");
const page = read("index.html")
  .replace(/<link rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/, (_, path: string) => `<style>${read(path)}</style>`)
  .replace(/<script type="module"[^>]*src="([^"]+)"[^>]*><\/script>/, (_, path: string) => `<script type="module">${read(path).replaceAll("</script", "<\\/script")}</script>`);
if (/(?:src|href)="\.\//.test(page) || readdirSync(join(built, "assets")).length !== 2) throw new Error("Something in the page was not packed.");
writeFileSync(join(root, "nfls.html"), page);
