import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'happy-dom',
    globals: true, // or Testing Library doesn't clean up after each test
    restoreMocks: true,
  },
});
