import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
// temporary local preview, delete after review
export default defineConfig({ plugins: [react(), tailwindcss()], server: { proxy: { '/api': 'http://localhost:3010' } } })
