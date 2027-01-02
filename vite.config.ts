import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Vercel previews have no Supabase settings of their own. Both values are public: the live site sends them to every browser.
if (process.env.VERCEL_ENV === 'preview') {
  process.env.VITE_SUPABASE_URL ||= 'https://vhblzjgthabvwpwixnqo.supabase.co'
  process.env.VITE_SUPABASE_ANON_KEY ||= 'sb_publishable_IIdnqVBZUvIb44Yzoxyc8Q_lcekdT7P'
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    // Project lives under OneDrive; native file watching often stalls / "not responding".
    watch: {
      usePolling: true,
      interval: 1000,
    },
  },
})
