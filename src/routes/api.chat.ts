import { createFileRoute } from '@tanstack/react-router'
import {
  chat,
  chatParamsFromRequest,
  maxIterations,
  memoryStream,
  resumeServerSentEventsResponse,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import { openaiCompatibleText } from '@tanstack/ai-openai/compatible'
import { withSkills } from '@tanstack/ai-skills'
import { reconstructChat, withPersistence } from '@tanstack/ai-persistence'
import { computerPrompt, systemPrompt } from '../agent/prompt.server'
import { trackRun } from '../agent/runs.server'
import { skillsFor } from '../agent/skills.server'
import { machineTools } from '../agent/tools.server'
import { cloudflare } from '../providers/cloudflare.server'
import { lab, machineOf } from '../server/lab.server'

function model() {
  const { LLM_BASE_URL, LLM_API_KEY, LLM_MODEL } = process.env
  if (!LLM_BASE_URL || !LLM_API_KEY || !LLM_MODEL)
    throw new Error('.env 里还没填 LLM_BASE_URL、LLM_API_KEY、LLM_MODEL')
  return openaiCompatibleText(LLM_MODEL, { baseURL: LLM_BASE_URL, apiKey: LLM_API_KEY })
}

/** 用户这次说的话；批准工具后接着跑时没有新的话 */
function lastWords(messages: ReadonlyArray<unknown>): string {
  const last = messages.at(-1) as { role?: string; content?: unknown; parts?: Array<{ type: string; content?: string }> }
  if (last?.role !== 'user') return ''
  const text =
    typeof last.content === 'string'
      ? last.content
      : (last.parts?.find((part) => part.type === 'text')?.content ?? '')
  return text.trim()
}

async function post(request: Request): Promise<Response> {
  const body = await request.clone().text()
  const params = await chatParamsFromRequest(request)
  const { threads, work, watches, persistence, store } = lab()
  const thread = threads.get(params.threadId)
  if (!thread) return new Response('这条对话不存在', { status: 404 })
  const words = lastWords(params.messages)
  const title = words.split('\n')[0]!.slice(0, 40)
  if (thread.provider === 'cloudflare') {
    threads.touch(thread.id, title)
    return cloudflare.chat(thread.id, request, { body, systemPrompt: computerPrompt(await store.list()), approval: thread.approval })
  }
  if (await persistence.stores.runs.findActiveRun!(thread.id))
    return new Response('上一条还在回复', { status: 409 })
  threads.touch(thread.id, title)

  const run = trackRun(params.runId)
  try {
    const { source, order } = await skillsFor(thread, words)
    const stream = chat({
      adapter: model(),
      messages: params.messages,
      threadId: thread.id,
      runId: params.runId,
      ...(params.parentRunId ? { parentRunId: params.parentRunId } : {}),
      ...(params.resume ? { resume: params.resume } : {}),
      systemPrompts: [systemPrompt(thread, await store.list()), ...order],
      tools: machineTools(thread, machineOf(thread), work, watches, run.controller.signal),
      agentLoopStrategy: maxIterations(40),
      abortController: run.controller,
      middleware: [
        withSkills(source),
        withPersistence(persistence),
        { name: 'forget-run', onFinish: run.done, onAbort: run.done, onError: run.done },
      ],
    })
    return toServerSentEventsResponse(stream, {
      abortController: run.controller,
      durability: { adapter: memoryStream(request) },
    })
  } catch (error) {
    run.done()
    throw error
  }
}

function get(request: Request): Response | Promise<Response> {
  const threadId = request.headers.get('x-thread')
  if (threadId && lab().threads.get(threadId)?.provider === 'cloudflare') return cloudflare.history(threadId, request)
  const durability = memoryStream(request)
  if (durability.resumeFrom() !== null) return resumeServerSentEventsResponse({ adapter: durability })
  return reconstructChat(lab().persistence, request, {
    authorize: async (threadId) => lab().threads.get(threadId) !== null,
  })
}

export const Route = createFileRoute('/api/chat')({
  server: {
    handlers: {
      GET: ({ request }) => get(request),
      POST: ({ request }) => post(request),
    },
  },
})
