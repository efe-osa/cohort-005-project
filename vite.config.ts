import { existsSync } from "node:fs";
import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig(({ command }) => {
  // Vite reads .env for the browser only. Development's server needs it too, for
  // the Knock keys. Variables that are already set win.
  if (command === "serve" && existsSync(".env")) process.loadEnvFile(".env");

  return { plugins: [tailwindcss(), reactRouter(), tsconfigPaths()] };
});
