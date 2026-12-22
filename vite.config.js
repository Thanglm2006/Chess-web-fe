import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    host: true, // Cho phép các thiết bị khác trong cùng Wi-Fi truy cập
    allowedHosts: ['chess-fe.caelestial.cv', 'chess-fe.caelestial.store'],
    hmr: {
      protocol: 'ws',
    },
    proxy: {
      '/api/state': 'http://localhost:5000',
      '/api/reset': 'http://localhost:5000',
      '/api/models': 'http://localhost:5000',
      '/api/move': 'http://localhost:5000',
      '/api/ai_move': 'http://localhost:5000',
      '/api': {
        target: 'https://chess.caelestial.cv',
        changeOrigin: true,
      },
      '/ws': {
        target: 'wss://chess.caelestial.cv',
        ws: true,
      }
    }
  }
})
