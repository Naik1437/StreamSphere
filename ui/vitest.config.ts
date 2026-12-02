import { defineConfig } from 'vitest/config'
export default defineConfig({test:{environment:'jsdom',include:['__tests__/**/*.test.tsx'],setupFiles:['./vitest.setup.ts'],restoreMocks:true}})
