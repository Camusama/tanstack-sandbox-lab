import { queryOptions } from '@tanstack/react-query'
import { getMachine, getSkillFile, getSkills, getSkillsFolder, getStore, getWork, listFiles, listProviders, listThreads } from '../server/functions'
import type { ProviderId } from './types'

export const threadsQuery = queryOptions({ queryKey: ['threads'], queryFn: () => listThreads() })

export const storeQuery = queryOptions({ queryKey: ['store'], queryFn: () => getStore() })

export const skillsQuery = queryOptions({ queryKey: ['skills'], queryFn: () => getSkills() })

export const skillsFolderQuery = queryOptions({
  queryKey: ['skills-folder'],
  queryFn: () => getSkillsFolder(),
  staleTime: Infinity,
})

export const skillFileQuery = (skill: string, path: string) =>
  queryOptions({
    queryKey: ['skill-file', skill, path],
    queryFn: () => getSkillFile({ data: { skill, path } }),
  })

export const providersQuery = queryOptions({
  queryKey: ['providers'],
  queryFn: () => listProviders(),
  staleTime: Infinity,
})

/** 机器挂在「对话 + 哪一家」下面，换一家就是另一台 */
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

/** 直接列 R2，和用哪家机器无关 */
export const filesQuery = (threadId: string, path: string) =>
  queryOptions({
    queryKey: ['files', threadId, path],
    queryFn: () => listFiles({ data: { threadId, path } }),
  })
