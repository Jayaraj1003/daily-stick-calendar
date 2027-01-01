import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const webDir = path.join(rootDir, "www");

fs.rmSync(webDir, { recursive: true, force: true });
fs.mkdirSync(webDir, { recursive: true });

const files = [
  "index.html",
  "styles.css",
  "app.js",
  "manifest.webmanifest",
  "sw.js",
  "privacy.html",
];

for (const f of files) {
  fs.copyFileSync(path.join(rootDir, f), path.join(webDir, f));
}

fs.cpSync(path.join(rootDir, "icons"), path.join(webDir, "icons"), {
  recursive: true,
});

console.log(`Copied PWA web bundle into ${webDir}`);
