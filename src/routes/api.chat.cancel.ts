import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { cancelRun } from '../agent/runs.server'

export const Route = createFileRoute('/api/chat/cancel')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body = z.object({ runId: z.string() }).safeParse(await request.json())
        if (!body.success) return new Response('缺少 runId', { status: 400 })
        cancelRun(body.data.runId)
        return new Response(null, { status: 204 })
      },
    },
  },
})
