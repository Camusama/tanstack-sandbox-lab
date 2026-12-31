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
import { systemPrompt } from '../agent/prompt.server'
import { trackRun } from '../agent/runs.server'
import { skills } from '../agent/skills.server'
import { machineTools } from '../agent/tools.server'
import { lab } from '../server/lab.server'

function model() {
  const { LLM_BASE_URL, LLM_API_KEY, LLM_MODEL } = process.env
  if (!LLM_BASE_URL || !LLM_API_KEY || !LLM_MODEL)
    throw new Error('.env 里还没填 LLM_BASE_URL、LLM_API_KEY、LLM_MODEL')
  return openaiCompatibleText(LLM_MODEL, { baseURL: LLM_BASE_URL, apiKey: LLM_API_KEY })
}

/** 用户这次说的第一行，当新对话的标题 */
function firstLine(messages: ReadonlyArray<unknown>): string {
  const last = messages.at(-1) as { role?: string; content?: unknown; parts?: Array<{ type: string; content?: string }> }
  if (last?.role !== 'user') return ''
  const text =
    typeof last.content === 'string'
      ? last.content
      : (last.parts?.find((part) => part.type === 'text')?.content ?? '')
  return text.trim().split('\n')[0]!.slice(0, 40)
}

async function post(request: Request): Promise<Response> {
  const params = await chatParamsFromRequest(request)
  const { threads, machines, persistence, store } = lab()
  const thread = threads.get(params.threadId)
  if (!thread) return new Response('这条对话不存在', { status: 404 })
  if (await persistence.stores.runs.findActiveRun!(thread.id))
    return new Response('上一条还在回复', { status: 409 })
  threads.touch(thread.id, firstLine(params.messages))

  const run = trackRun(params.runId)
  try {
    const stream = chat({
      adapter: model(),
      messages: params.messages,
      threadId: thread.id,
      runId: params.runId,
      ...(params.parentRunId ? { parentRunId: params.parentRunId } : {}),
      ...(params.resume ? { resume: params.resume } : {}),
      systemPrompts: [systemPrompt(thread, await store.list())],
      tools: machineTools(thread, machines, run.controller.signal),
      agentLoopStrategy: maxIterations(40),
      abortController: run.controller,
      middleware: [
        withSkills(skills),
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
