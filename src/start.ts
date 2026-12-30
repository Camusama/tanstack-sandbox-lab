import { createCsrfMiddleware, createStart } from '@tanstack/react-start'

/** 这些接口能在机器上跑命令，别的网站不许借浏览器来调。普通打开页面不受影响。 */
export const startInstance = createStart(() => ({
  requestMiddleware: [
    createCsrfMiddleware({
      filter: ({ request, handlerType }) =>
        handlerType === 'serverFn' || new URL(request.url).pathname.startsWith('/api/'),
    }),
  ],
}))
