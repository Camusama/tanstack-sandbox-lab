import { runPersistenceConformance } from '@tanstack/ai-persistence/testkit'
import { sqlitePersistence } from '../src/store/chat-persistence.server'
import { openDatabase } from '../src/store/db.server'

// 本项目只有普通对话：不生成图片音视频（artifacts、blobs、generationRuns），不用 activity 消息，
// agent 不在机器里跑，也就没有要回收的脱离运行（listReclaimable）。
runPersistenceConformance('SQLite', () => sqlitePersistence(openDatabase(':memory:')), {
  skip: ['artifacts', 'blobs', 'generationRuns', 'activities'],
  skipMethods: ['runs.listReclaimable'],
})
