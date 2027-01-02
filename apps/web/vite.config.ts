import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { port: 5173 },
  test: {
    environment: 'happy-dom',
    globals: true, // or Testing Library doesn't clean up after each test
    restoreMocks: true,
  },
});
