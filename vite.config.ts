import tailwindcss from '@tailwindcss/vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import { config } from 'dotenv'
import { nitro } from 'nitro/vite'
import { defineConfig } from 'vite'

// 开发时服务端代码就跑在这个进程里，密钥从 .env 读进 process.env，不会进前端包。
config({ quiet: true })

export default defineConfig({
  server: { host: '127.0.0.1', port: 3300, strictPort: true },
  plugins: [nitro(), tailwindcss(), tanstackStart(), viteReact()],
})
