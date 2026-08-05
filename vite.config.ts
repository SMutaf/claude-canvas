import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The canvas app lives in src/web and is built into dist-web, which the bridge
// process serves statically.
export default defineConfig({
  root: "src/web",
  plugins: [react()],
  build: {
    outDir: "../../dist-web",
    emptyOutDir: true,
  },
});
