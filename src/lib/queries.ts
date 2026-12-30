import { queryOptions } from '@tanstack/react-query'
import { getMachine, listFiles, listProviders, listStore, listThreads } from '../server/functions'
import type { ProviderId } from './types'

export const threadsQuery = queryOptions({ queryKey: ['threads'], queryFn: () => listThreads() })

export const storeQuery = queryOptions({ queryKey: ['store'], queryFn: () => listStore() })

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
  })

export const filesQuery = (threadId: string, provider: ProviderId, path: string) =>
  queryOptions({
    queryKey: [...machineKey(threadId, provider), 'files', path],
    queryFn: () => listFiles({ data: { threadId, path } }),
  })
