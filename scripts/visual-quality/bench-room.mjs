// Run with node scripts/visual-quality/bench-room.mjs. Each line is one independent room.
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { chromium } from "playwright";

const web = fileURLToPath(new URL("../../packages/3dvibegame-web/", import.meta.url));
const bundle = await build({
  root: web,
  configFile: false,
  publicDir: false,
  logLevel: "error",
  esbuild: { jsx: "automatic" },
  build: {
    write: false,
    rollupOptions: {
      input: web + "visual-quality/room.tsx",
      output: { inlineDynamicImports: true },
    },
  },
});
const script = bundle.output.find((chunk) => chunk.type === "chunk" && chunk.isEntry).code;
const browser = await chromium.launch();
try {
  for (const houses of [0, 25, 100]) {
    const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
    page.on("pageerror", (error) => console.error(error));
    await page.route("**/*", (route) => {
      const { pathname, origin } = new URL(route.request().url());
      if (origin !== "http://room.test") return route.abort();
      if (pathname === "/")
        return route.fulfill({
          contentType: "text/html",
          body: '<!doctype html><body style="margin:0;height:100vh"><script type="module" src="/room.js"></script>',
        });
      if (pathname === "/room.js")
        return route.fulfill({ contentType: "text/javascript", body: script });
      if (pathname.startsWith("/textures/grass/"))
        return route.fulfill({ path: web + "public" + pathname });
      return route.abort();
    });
    await page.goto(`http://room.test/?timeOfDay=12&houses=${houses}`);
    const result = await page.waitForFunction(() => window.result, null, { timeout: 120000 });
    console.log(JSON.stringify({ chromium: browser.version(), ...(await result.jsonValue()) }));
    await page.close();
  }
} finally {
  await browser.close();
}
