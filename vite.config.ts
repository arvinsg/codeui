import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const environment = loadEnv(mode, process.cwd(), '');
  const serverPort = Number(process.env.ARVINUI_PORT || environment.ARVINUI_PORT || 4310);
  return {
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      port: Number(process.env.ARVINUI_WEB_PORT || environment.ARVINUI_WEB_PORT || 5173),
      strictPort: true,
      proxy: {
        '/api': `http://127.0.0.1:${serverPort}`,
        '/ws': {
          target: `ws://127.0.0.1:${serverPort}`,
          ws: true,
        },
      },
    },
    build: {
      outDir: 'dist',
    },
  };
});
