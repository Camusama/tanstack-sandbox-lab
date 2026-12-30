import { queryOptions } from '@tanstack/react-query'
import { getMachine, getStore, getWork, listFiles, listProviders, listThreads } from '../server/functions'
import type { ProviderId } from './types'

export const threadsQuery = queryOptions({ queryKey: ['threads'], queryFn: () => listThreads() })

export const storeQuery = queryOptions({ queryKey: ['store'], queryFn: () => getStore() })

export const providersQuery = queryOptions({
  queryKey: ['providers'],
  queryFn: () => listProviders(),
  staleTime: Infinity,
})

/** 机器和文件都挂在「对话 + 哪一家」下面，换一家就是另一份数据 */
export const machineKey = (threadId: string, provider: ProviderId) => [
  'machine',
  threadId,
  provider,
]

export const machineQuery = (threadId: string, provider: ProviderId) =>
  queryOptions({
    queryKey: machineKey(threadId, provider),
    queryFn: () => getMachine({ data: { threadId } }),
    // 只查登记，不碰机器。回复到一半换了机器，页面几秒内能跟上
    refetchInterval: 3000,
  })

export const workQuery = (threadId: string) =>
  queryOptions({
    queryKey: ['work', threadId],
    queryFn: () => getWork({ data: { threadId } }),
    refetchInterval: 1500,
  })

export const filesQuery = (threadId: string, provider: ProviderId, path: string) =>
  queryOptions({
    queryKey: [...machineKey(threadId, provider), 'files', path],
    queryFn: () => listFiles({ data: { threadId, path } }),
  })
