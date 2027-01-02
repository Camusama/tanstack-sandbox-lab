import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { cancelRun } from '../agent/runs.server'
import { cloudflare } from '../providers/cloudflare.server'
import { lab } from '../server/lab.server'

export const Route = createFileRoute('/api/chat/cancel')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body = z.object({ runId: z.string(), threadId: z.string().optional() }).safeParse(await request.json())
        if (!body.success) return new Response('缺少 runId', { status: 400 })
        const { runId, threadId } = body.data
        if (threadId && lab().threads.get(threadId)?.provider === 'cloudflare') await cloudflare.cancel(threadId, runId)
        else cancelRun(runId)
        return new Response(null, { status: 204 })
      },
    },
  },
})
